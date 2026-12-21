// VAY-2730: the help page vayada.com/ai-apps/airbnb shows the setup tools' descriptions word for
// word, as the AI app sees them. The page reads them from setup-tools.json; this test fails when
// that file and the registry differ, or when a setup tool is missing from it. To write the file
// again from the registry: UPDATE_AI_HELP_TOOLS=1 npx vitest run src/ai/mcp/setupToolsHelpPage.test.ts
import { readFileSync, writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AI_ACTIONS, CHANGE_ACTIONS } from "../actions/registry.js";
import { mcpChangeDescription } from "./mcpChanges.js";

const FILE = new URL("../../../../landing/app/ai-apps/airbnb/setup-tools.json", import.meta.url);

/** The order the page lists them in: the order the AI app sets a hotel up in. */
const ORDER = [
  "setup_status_get",
  "listing_source_set",
  "property_presentation_set",
  "property_photos_import",
  "room_type_create",
  "room_types_list",
  "room_type_update",
  "room_count_set",
  "room_amenities_set",
  "room_photos_import",
  "booking_design_set",
  "calendar_open",
  "prices_set_initial",
  "booking_page_publish",
] as const;
/** Not setup-only, but part of setting a hotel up: the reads and publishing. */
const ALSO = ["setup_status_get", "room_types_list", "booking_page_publish"];

const onMcp = (action: { surfaces?: readonly string[] }) => (action.surfaces ?? []).includes("mcp");

/** What tools/list says: a change's description gets the line MCP adds to every change. */
function expected() {
  return ORDER.map((name) => {
    const change = CHANGE_ACTIONS.find((candidate) => candidate.name === name && onMcp(candidate));
    if (change) return { name, description: mcpChangeDescription(change) };
    const read = AI_ACTIONS.find((candidate) => candidate.name === name);
    if (!read) throw new Error(`${name} is not an AI tool any more`);
    return { name, description: read.description };
  });
}

describe("the setup help page's tool texts (VAY-2730)", () => {
  it("lists every setup tool an AI app is offered", () => {
    const setupOnly = CHANGE_ACTIONS.filter((action) => action.setupOnly && onMcp(action)).map(
      (action) => action.name,
    );
    expect([...ORDER].filter((name) => !ALSO.includes(name)).sort()).toEqual(
      [...new Set(setupOnly)].sort(),
    );
  });

  it("shows each one word for word as the AI app sees it", () => {
    if (process.env["UPDATE_AI_HELP_TOOLS"] === "1") {
      writeFileSync(FILE, `${JSON.stringify(expected(), null, 2)}\n`);
    }
    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(expected());
  });
});
