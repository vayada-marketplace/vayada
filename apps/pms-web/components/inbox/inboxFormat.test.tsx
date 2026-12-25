import { describe, expect, it } from "vitest";

import type { InboxChannel, InboxThread } from "@/services/messaging";
import deMessages from "../../messages/de.json";
import enMessages from "../../messages/en.json";

import {
  formatInboxCalendarDay,
  inboxFoldsMessage,
  INBOX_CHANNELS,
  formatInboxStayDates,
  formatInboxTime,
  formatPropertyDateTimeInput,
  heldRouteReason,
  inboxContextLabel,
  inboxGuestName,
  inboxPreview,
  inboxRouteLabel,
  inboxRowStatus,
  inboxWait,
  inboxStayLabel,
  inboxSubtitle,
  inboxStayStatus,
  inboxChannelFilterValue,
  inboxSourceBadge,
  inboxSourceLabel,
  instagramProfileUrl,
  nextDay,
  propertyLocalDateTimeToIso,
  propertyToday,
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

  // Intl puts thin spaces (U+2009) around the dash of a date range.
  describe("the new list (VAY-2650)", () => {
    const stay = (checkIn: string, checkOut: string, status = "confirmed") =>
      ({
        state: "linked",
        bookingId: "booking-1",
        reference: "BK-1",
        stay: {
          checkIn,
          checkOut,
          nights: 3,
          adults: 2,
          children: 0,
          roomCount: 1,
          roomName: "Studio 1",
          roomNumber: null,
          status,
        },
      }) satisfies InboxThread["conversationContext"];
    const row = (
      patch: Partial<InboxThread> & { last?: Partial<InboxThread["lastMessage"]> } = {},
    ) => {
      const { last, ...rest } = patch;
      return {
        attentionState: "needs_attention",
        followUpAt: null,
        replyDraftWaiting: false,
        conversationContext: stay("2026-12-06", "2026-12-09"),
        ...rest,
        lastMessage: {
          preview: "Is there parking near the villa?",
          at: "2026-12-11T10:00:00.000Z",
          hasAttachments: false,
          direction: "inbound",
          undelivered: false,
          ...last,
        },
      } satisfies Parameters<typeof inboxRowStatus>[0];
    };
    const today = "2026-12-11";

    it("shows one status chip per row, most urgent first", () => {
      expect(inboxRowStatus(row(), today)).toEqual({
        kind: "unanswered",
        since: "2026-12-11T10:00:00.000Z",
      });
      expect(inboxRowStatus(row({ replyDraftWaiting: true }), today)).toEqual({
        kind: "ai_draft",
      });
      expect(inboxRowStatus(row({ last: { direction: "outbound" } }), today)).toEqual({
        kind: "waiting_on_guest",
      });
      // The hotel's reply was held or failed: the guest still waits, since we can't say when.
      expect(
        inboxRowStatus(row({ last: { direction: "outbound", undelivered: true } }), today),
      ).toEqual({ kind: "unanswered", since: null });
      expect(
        inboxRowStatus(
          row({ attentionState: "follow_up", followUpAt: "2026-12-12T09:00:00.000Z" }),
          today,
        ),
      ).toEqual({ kind: "snoozed", until: "2026-12-12T09:00:00.000Z" });
      expect(inboxRowStatus(row({ attentionState: "done" }), today)).toBeNull();
      expect(inboxRowStatus(row({ last: { direction: null, at: null } }), today)).toBeNull();
      // An API without the new fields: no chip rather than a wrong one.
      expect(inboxRowStatus(row({ last: { direction: undefined } }), today)).toBeNull();
    });

    it("says No reply needed only for a short thank-you after the stay (pick C1)", () => {
      const thanks = { last: { preview: "Thank you so much, we had a lovely stay!" } };
      expect(inboxRowStatus(row(thanks), today)).toEqual({ kind: "no_reply_needed" });
      for (const preview of [
        "Danke für alles!",
        "Vielen Dank, bis bald",
        "Dank je wel",
        "Terima kasih banyak",
        "Makasih ya",
        "Merci beaucoup",
      ])
        expect(inboxRowStatus(row({ last: { preview } }), today)).toEqual({
          kind: "no_reply_needed",
        });
      // The stay hasn't ended, the text is long, or there is no thank-you: the guest waits.
      expect(
        inboxRowStatus(
          row({ ...thanks, conversationContext: stay("2026-12-10", "2026-12-14") }),
          today,
        ),
      ).toMatchObject({ kind: "unanswered" });
      expect(
        inboxRowStatus(
          row({ last: { preview: `Thanks! ${"Could you also check ".repeat(8)}` } }),
          today,
        ),
      ).toMatchObject({ kind: "unanswered" });
      // A thank-you with a question still waits for an answer.
      expect(
        inboxRowStatus(row({ last: { preview: "Thanks! Could you send the invoice?" } }), today),
      ).toMatchObject({ kind: "unanswered" });
      expect(inboxRowStatus(row({ last: { preview: "Is the pool open?" } }), today)).toMatchObject({
        kind: "unanswered",
      });
      expect(
        inboxRowStatus(
          row({
            ...thanks,
            conversationContext: { state: "unlinked", bookingId: null, sourceReference: null },
          }),
          today,
        ),
      ).toMatchObject({ kind: "unanswered" });
    });

    it("names the stay instead of the booking number, month first in English (VAY-2745)", () => {
      expect(inboxStayLabel({ conversationContext: stay("2026-12-06", "2026-12-09") }, "en")).toBe(
        "Dec 6\u2009–\u20099 · Studio 1",
      );
      expect(inboxStayLabel({ conversationContext: stay("2026-12-06", "2026-12-09") }, "de")).toBe(
        "6.–9. Dez. · Studio 1",
      );
      expect(formatInboxStayDates("2026-12-28", "2027-01-02", "en")).toBe(
        "Dec 28\u2009–\u2009Jan 2",
      );
      expect(formatInboxStayDates("2026-12-06", "2026-12-09", "en", true)).toBe(
        "Sun, Dec 6\u2009–\u2009Wed, Dec 9",
      );
      expect(
        inboxStayLabel(
          {
            conversationContext: {
              state: "inquiry",
              bookingId: null,
              sourceReference: "INQ-7",
              arrivalDate: "2027-01-02",
              departureDate: "2027-01-05",
              adults: 2,
              children: 1,
            },
          },
          "en",
        ),
      ).toBe("Inquiry · Jan 2\u2009–\u20095");
      expect(
        inboxStayLabel(
          { conversationContext: { state: "unlinked", bookingId: null, sourceReference: "X-1" } },
          "en",
        ),
      ).toBe("Unlinked · X-1");
    });

    it('reads a September stay as Channel Manager does, not "5 – 12 Sept" (VAY-2745)', () => {
      expect(formatInboxStayDates("2026-09-05", "2026-09-12", "en")).toBe("Sep 5\u2009–\u200912");
      expect(formatInboxStayDates("2026-11-28", "2026-12-02", "en")).toBe(
        "Nov 28\u2009–\u2009Dec 2",
      );
    });

    it("tells where the stay is in the header", () => {
      expect(inboxStayStatus(stay("2026-12-06", "2026-12-09"), today)).toBe("checked_out");
      expect(inboxStayStatus(stay("2026-12-11", "2026-12-14"), today)).toBe("arrives_today");
      expect(inboxStayStatus(stay("2026-12-12", "2026-12-14"), today)).toBe("arrives_tomorrow");
      expect(inboxStayStatus(stay("2026-12-09", "2026-12-14"), today)).toBe("in_house");
      expect(inboxStayStatus(stay("2026-12-20", "2026-12-23"), today)).toBe("upcoming");
      expect(inboxStayStatus(stay("2026-12-20", "2026-12-23", "canceled"), today)).toBe(
        "cancelled",
      );
      expect(inboxStayStatus(stay("2026-12-09", "2026-12-10", "no_show"), today)).toBe("no_show");
      expect(
        inboxStayStatus({ state: "unlinked", bookingId: null, sourceReference: null }, today),
      ).toBeNull();
    });

    it("counts how long the guest has waited and the property's day", () => {
      const now = new Date("2026-12-11T12:00:00.000Z");
      expect(inboxWait("2026-12-11T11:40:00.000Z", now)).toEqual({ count: 20, unit: "minutes" });
      expect(inboxWait("2026-12-11T11:59:50.000Z", now)).toEqual({ count: 1, unit: "minutes" });
      expect(inboxWait("2026-12-11T07:00:00.000Z", now)).toEqual({ count: 5, unit: "hours" });
      expect(inboxWait("2026-12-08T12:00:00.000Z", now)).toEqual({ count: 3, unit: "days" });
      expect(propertyToday("Asia/Makassar", new Date("2026-12-11T17:00:00.000Z"))).toBe(
        "2026-12-12",
      );
      expect(propertyToday("Europe/Berlin", new Date("2026-12-11T17:00:00.000Z"))).toBe(
        "2026-12-11",
      );
      expect(nextDay("2026-12-31")).toBe("2027-01-01");
      expect(formatInboxTime("2026-11-20T10:00:00.000Z", now, "en")).toBe("Nov 20");
    });
  });

  describe("the conversation (VAY-2650 part 3)", () => {
    const longText = [
      "Dear guest,",
      "",
      "Check-in is from 14:00.",
      "Parking is free.",
      "Breakfast is 7–10.",
      "See you soon!",
    ].join("\n");
    const delivery = (origin?: "vayada" | "channel" | "unknown") => ({
      state: "sent" as const,
      channel: "ota" as const,
      reasonCode: null,
      providerAcknowledgedAt: null,
      ...(origin ? { origin } : {}),
    });
    const hotelMessage = {
      direction: "outbound" as const,
      delivery: delivery("channel"),
      sender: { type: "property_user" as const, name: null },
      text: longText,
    };

    it("folds long hotel messages sent in the channel's own tools, and nothing else", () => {
      expect(inboxFoldsMessage(hotelMessage, "ota")).toBe(true);
      expect(inboxFoldsMessage({ ...hotelMessage, text: "x".repeat(321) }, "ota")).toBe(true);
      // Short, sent through vayada, from the guest, on email or Instagram: shown in full.
      expect(inboxFoldsMessage({ ...hotelMessage, text: "See you at 14:00!" }, "ota")).toBe(false);
      expect(inboxFoldsMessage({ ...hotelMessage, delivery: delivery("vayada") }, "ota")).toBe(
        false,
      );
      // History where an old vayada reply and a channel message look alike, or an API from before
      // the origin existed: shown in full.
      expect(inboxFoldsMessage({ ...hotelMessage, delivery: delivery("unknown") }, "ota")).toBe(
        false,
      );
      expect(inboxFoldsMessage({ ...hotelMessage, delivery: delivery() }, "ota")).toBe(false);
      expect(inboxFoldsMessage({ ...hotelMessage, delivery: null }, "ota")).toBe(false);
      expect(inboxFoldsMessage({ ...hotelMessage, direction: "inbound" }, "ota")).toBe(false);
      expect(inboxFoldsMessage(hotelMessage, "email")).toBe(false);
      expect(
        inboxFoldsMessage({ ...hotelMessage, sender: { type: "concierge", name: null } }, "ota"),
      ).toBe(false);
    });

    it("names a stay's calendar day the same in every browser zone", () => {
      expect(formatInboxCalendarDay("2026-12-09", "en")).toBe("Wed, Dec 9");
      expect(formatInboxCalendarDay("2026-12-09", "en", false)).toBe("Dec 9");
      expect(formatInboxCalendarDay("2026-12-09", "de")).toBe("Mi., 9. Dez.");
      expect(formatInboxCalendarDay("not a day", "en")).toBe("not a day");
    });
  });

  describe("inboxSubtitle (VAY-2745)", () => {
    const translator =
      (messages: Record<string, string>) =>
      (key: string, params: Record<string, string | number> = {}) =>
        Object.entries(params).reduce(
          (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
          messages[key] ?? key,
        );
    const en = translator(enMessages as Record<string, string>);
    const de = translator(deMessages as Record<string, string>);

    it("counts what needs a reply and the unread conversations", () => {
      expect(inboxSubtitle(7, 2, en)).toBe("7 need a reply · 2 unread");
      expect(inboxSubtitle(1, 1, en)).toBe("1 needs a reply · 1 unread");
      expect(inboxSubtitle(7, 2, de)).toBe("7 warten auf Antwort · 2 ungelesen");
      expect(inboxSubtitle(1, 0, de)).toBe("1 wartet auf Antwort");
    });

    it("leaves out 0 unread and says when nothing needs a reply", () => {
      expect(inboxSubtitle(3, 0, en)).toBe("3 need a reply");
      expect(inboxSubtitle(3, null, en)).toBe("3 need a reply");
      expect(inboxSubtitle(0, 0, en)).toBe("Nothing needs a reply");
      expect(inboxSubtitle(0, 4, en)).toBe("Nothing needs a reply · 4 unread");
    });
  });
});
