import { describe, expect, it } from "vitest";

import type { InboxChannel } from "@/services/messaging";

import {
  INBOX_CHANNELS,
  formatInboxTime,
  formatPropertyDateTimeInput,
  heldRouteReason,
  inboxContextLabel,
  inboxGuestName,
  inboxPreview,
  inboxRouteLabel,
  inboxChannelFilterValue,
  inboxSourceBadge,
  inboxSourceLabel,
  instagramProfileUrl,
  propertyLocalDateTimeToIso,
} from "./inboxFormat";

describe("Inbox presentation helpers", () => {
  it("draws every channel's badge and filter option from one map (VAY-2605)", () => {
    expect(Object.keys(INBOX_CHANNELS)).toEqual(["ota", "email", "instagram"]);
    expect(inboxSourceBadge({ channel: "ota", providerChannel: "booking_com" })).toEqual({
      label: "Booking.com",
      letter: "B",
      className: "bg-[#003580]",
    });
    expect(inboxSourceBadge({ channel: "ota", providerChannel: "Airbnb" })).toMatchObject({
      label: "Airbnb",
      letter: "A",
    });
    expect(inboxSourceBadge({ channel: "ota", providerChannel: " expedia " })).toEqual({
      label: "expedia",
      letter: "e",
      className: "bg-gray-500",
    });
    expect(inboxSourceBadge({ channel: "ota", providerChannel: null })).toMatchObject({
      label: "OTA",
      letter: "O",
    });
    expect(inboxSourceBadge({ channel: "email", providerChannel: "airbnb" })).toMatchObject({
      label: "Email",
      letter: "E",
    });
    // VAY-2496: Concierge's Instagram chats.
    expect(inboxSourceBadge({ channel: "instagram", providerChannel: null })).toEqual({
      label: "Instagram",
      letter: "I",
      className: "bg-[#E1306C]",
    });
    // A channel the map does not know yet still renders, on the neutral badge.
    expect(
      inboxSourceBadge({ channel: "whatsapp" as InboxChannel, providerChannel: null }),
    ).toEqual({ label: "whatsapp", letter: "w", className: "bg-gray-500" });
    expect(inboxChannelFilterValue("email")).toBe("email");
    expect(inboxChannelFilterValue("instagram")).toBe("instagram");
    expect(inboxChannelFilterValue("toString")).toBe("");
    expect(inboxChannelFilterValue(null)).toBe("");
  });

  it("keeps source, context, and route meaning explicit", () => {
    expect(inboxSourceLabel({ channel: "ota", providerChannel: "booking_com" })).toBe(
      "Booking.com",
    );
    expect(
      inboxContextLabel({
        conversationContext: {
          state: "inquiry",
          bookingId: null,
          sourceReference: "INQ-7",
          arrivalDate: null,
          departureDate: null,
          adults: null,
          children: null,
        },
      }),
    ).toBe("Inquiry · INQ-7");
    expect(
      inboxRouteLabel({
        state: "ready",
        channel: "ota",
        providerChannel: "airbnb",
        reasonCode: null,
      }),
    ).toBe("Replying through Airbnb");
    expect(heldRouteReason("guest_email_unavailable")).toBe("guest email is unavailable");
    expect(heldRouteReason("reply_in_instagram")).toBe("reply to the guest in Instagram");
    // An Instagram chat is named by the guest's username, when the reader may see it.
    const instagram = {
      conversationContext: { state: "unlinked", bookingId: null, sourceReference: null },
      concierge: {
        answering: "concierge",
        teamActiveUntil: null,
        guestUsername: "anna.weber",
        accountUsername: "examplevillas",
      },
    } as const;
    expect(inboxContextLabel(instagram)).toBe("@anna.weber");
    expect(
      inboxContextLabel({
        ...instagram,
        concierge: { ...instagram.concierge, guestUsername: null },
      }),
    ).toBe("Direct message");
    expect(instagramProfileUrl("anna.weber")).toBe("https://www.instagram.com/anna.weber/");
    expect(heldRouteReason("ota_replies_disabled")).toBe("answer in Booking.com or Airbnb for now");
  });

  it("uses truthful fallbacks for missing guest and message data", () => {
    expect(inboxGuestName({ guest: { displayName: null } })).toBe("Unknown guest");
    expect(inboxPreview({ lastMessage: { preview: null, at: null, hasAttachments: false } })).toBe(
      "No messages yet",
    );
    expect(
      inboxPreview({
        lastMessage: {
          preview: null,
          at: "2026-09-04T00:00:00.000Z",
          hasAttachments: true,
        },
      }),
    ).toBe("Attachment");
  });

  it("formats recent queue activity compactly", () => {
    const now = new Date("2026-09-04T12:00:00.000Z");
    expect(formatInboxTime("2026-09-04T11:48:00.000Z", now)).toBe("12m");
    expect(formatInboxTime("2026-09-04T09:00:00.000Z", now)).toBe("3h");
  });

  it("converts follow-up wall time through the property timezone", () => {
    expect(propertyLocalDateTimeToIso("2026-09-05T09:00", "Europe/Berlin")).toBe(
      "2026-09-05T07:00:00.000Z",
    );
    expect(formatPropertyDateTimeInput(new Date("2026-09-05T07:00:00.000Z"), "Europe/Berlin")).toBe(
      "2026-09-05T09:00",
    );
    expect(propertyLocalDateTimeToIso("2026-03-29T02:30", "Europe/Berlin")).toBeNull();
  });
});
