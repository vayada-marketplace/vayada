// VAY-2729 (AI onboarding from an Airbnb link, VAY-2721; coordinator 2026-12-20, option 1): the
// first run opens the calendar only once the hotel has a room type, and a hotel the AI app sets up
// gets its rooms after its first run. This opens it with the first run's own defaults (all year, a
// one-night minimum, the next 365 days prepared), after the rooms and before publishing. A hotel
// that has a calendar keeps it (`opened: false`). No Undo: guests see nothing until the booking
// page is published, and the owner changes the calendar in the PMS.
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

export const calendarOpen = defineChangeAction({
  name: "calendar_open",
  version: 1,
  description:
    "Opens a new hotel's calendar all year (one-night minimum, the next 365 days bookable), as " +
    "vayada's setup does. Call it once, after the room types and their number of rooms are set " +
    "and before publishing the booking page: publishing needs it. A hotel that has a calendar " +
    "keeps its settings (opened: false when nothing changed); calling it again after a failure " +
    "finishes what is missing. Only while the booking page isn't live.",
  route: "POST /api/hotel-setup/properties/:propertyId/first-run/calendar",
  body: z.strictObject({}),
  idempotency: { in: "header" },
  preconditions: [],
  // Opens a calendar the hotel has none of; one that exists is left as it is.
  addsNew: true,
  setupOnly: true,
  authoritySites: ["first_run_calendar_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({ opened: z.boolean() }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2729",
});
