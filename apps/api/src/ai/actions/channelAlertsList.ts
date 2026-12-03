// The channel manager's state and open problems for one property (VAY-2509; design note §3.2
// channel_alerts_list), from the PMS Channel manager page's read (VAY-2606): owners and staff with
// Channel manager rights. Keeps the connection, the sync state and the problems as the page words
// them; drops the OTA's own reservation codes (decision 206), retry and job details, markups,
// mappings and the rooms list.
import { z } from "zod";

import { defineRouteAction } from "./defineRouteAction.js";

export const channelAlertsList = defineRouteAction({
  name: "channel_alerts_list",
  version: 1,
  description:
    "Shows one property's channel manager (Channex: Booking.com, Airbnb): whether it is " +
    "connected, whether prices and availability are going out, when bookings were last " +
    "checked, and the open problems (type, channel, room type, dates, error, since when, " +
    "whether someone has looked at it). No guest details and no OTA reservation codes.",
  route: "GET /api/pms/properties/:propertyId/channel-manager",
  output: z.object({
    propertyId: z.string(),
    connection: z.object({
      status: z.enum(["connected", "disconnected", "suspended", "degraded", "setup_incomplete"]),
    }),
    sync: z.object({
      prices: z.object({
        status: z.enum(["ok", "partial", "retrying", "failed", "never"]),
        lastSuccessAt: z.string().nullable(),
      }),
      bookings: z.object({
        status: z.enum(["ok", "retrying", "failed", "never"]),
        lastCheckedAt: z.string().nullable(),
      }),
    }),
    problems: z.array(
      z.object({
        id: z.string(),
        eventType: z.string(),
        channel: z.string().nullable(),
        roomTypeName: z.string().nullable(),
        dateFrom: z.string().nullable(),
        dateTo: z.string().nullable(),
        errorType: z.string().nullable(),
        firstOccurredAt: z.string(),
        acknowledgedAt: z.string().nullable(),
      }),
    ),
  }),
  permission: "pms.channel_manager.read",
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  contractVersion: "pms-channel-manager-view.v1",
  reviewedBy: "Flamur Maliqi",
  mcpReviewedFields: {
    "problems[].roomTypeName": "the hotel's own room type name, not a person's",
  },
});
