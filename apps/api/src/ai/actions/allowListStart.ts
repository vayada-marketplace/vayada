// A starting output allow-list for a new AI action (VAY-2509, moved from VAY-2507). It is written
// from one real answer of the route, with every field commented out: dropped until the author
// keeps it. The author then uncomments only what the action's job needs, and tightens types
// (enums instead of strings). Run it with allowListStart.test.ts:
//
//   AI_ALLOWLIST_START=bookings_get@2 npm --workspace vayada-api run test -- src/ai/actions/allowListStart.test.ts
//
// which runs the action's route on its fixture's test data and prints the file.

const INDENT = "  ";
/** A key some elements of an array lack. */
const MISSING = Symbol("missing");

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Zod source for every value one field took in the answer (all elements of an array together):
 * `.nullable()` when one was null, `.optional()` when an element lacked the field.
 */
function schemaFor(samples: readonly unknown[], depth: number): string {
  const present = samples.filter((sample) => sample !== MISSING);
  const values = present.filter((sample) => sample !== null && sample !== undefined);
  const suffix =
    (values.length < present.length ? ".nullable()" : "") +
    (present.length < samples.length ? ".optional()" : "");
  if (values.length === 0) return `z.null()${present.length < samples.length ? ".optional()" : ""}`;
  const first = values[0];
  let source: string;
  if (Array.isArray(first)) {
    const items = values.flatMap((value) => (Array.isArray(value) ? value : []));
    source = items.length
      ? `z.array(${schemaFor(items, depth)})`
      : "z.array(z.unknown() /* empty in this answer */)";
  } else if (isObject(first)) {
    const objects = values.filter(isObject);
    const keys = [...new Set(objects.flatMap((object) => Object.keys(object)))];
    if (keys.length === 0) {
      source = "z.object({})";
    } else {
      const inner = INDENT.repeat(depth + 1);
      const lines = keys.map((key) => {
        const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
        const childSamples = objects.map((object) => (key in object ? object[key] : MISSING));
        return `${inner}${name}: ${schemaFor(childSamples, depth + 1)},`;
      });
      source = `z.object({\n${lines.join("\n")}\n${INDENT.repeat(depth)}})`;
    }
  } else if (typeof first === "string") {
    source = "z.string()";
  } else if (typeof first === "number") {
    source = "z.number()";
  } else if (typeof first === "boolean") {
    source = "z.boolean()";
  } else {
    source = "z.unknown()";
  }
  return source + suffix;
}

/** Zod source for one value as it appeared in the answer. */
export function schemaSource(value: unknown): string {
  return schemaFor([value], 0);
}

/**
 * The starting allow-list for a route's answer: every field commented out, so nothing leaves
 * until the author keeps it.
 */
export function startingAllowList(answer: unknown, heading: string): string {
  const source = schemaSource(answer);
  const lines = source.split("\n");
  const body =
    isObject(answer) && lines.length > 2
      ? [lines[0], ...lines.slice(1, -1).map((line) => `  // ${line.slice(2)}`), lines.at(-1)]
      : // Not an object with fields: nothing to keep field by field, so all of it is commented.
        lines.map((line, index) => (index === 0 ? line : `// ${line}`));
  const output =
    isObject(answer) && lines.length > 2
      ? `output: ${body.join("\n")},`
      : `// output: ${body.join("\n")},`;
  return [
    `// Starting allow-list for ${heading}: every field is dropped (commented out).`,
    "// Keep only what the action needs; no guest names, contacts, guest text or money on MCP.",
    output,
    "",
  ].join("\n");
}
