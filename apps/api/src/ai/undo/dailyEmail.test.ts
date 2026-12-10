import { describe, expect, it } from "vitest";

import {
  changeTitle,
  dailyEmailText,
  dayText,
  hotelClock,
  validTimeZone,
  type DailyChange,
  type DailyFacts,
} from "./dailyEmail.js";

const TZ = "Europe/Berlin";
const HOTEL = "11111111-1111-4111-8111-111111111111";
const OTHER_HOTEL = "22222222-2222-4222-8222-222222222222";
const ROOM_7 = "aaaaaaaa-0000-4000-8000-000000000007";
const ROOM_12 = "aaaaaaaa-0000-4000-8000-000000000012";
const ROOM_14 = "aaaaaaaa-0000-4000-8000-000000000014";
const ROOM_3 = "aaaaaaaa-0000-4000-8000-000000000003";
const BOOKING_41 = "bbbbbbbb-0000-4000-8000-000000001041";
const BOOKING_43 = "bbbbbbbb-0000-4000-8000-000000001043";
const BOOKING_44 = "bbbbbbbb-0000-4000-8000-000000001044";
const BOOKING_38 = "bbbbbbbb-0000-4000-8000-000000001038";
const BLOCK = "cccccccc-0000-4000-8000-000000000001";
const BLOCK_2 = "cccccccc-0000-4000-8000-000000000002";
const ASSIGNMENT = "dddddddd-0000-4000-8000-000000000001";

const facts: DailyFacts = {
  rooms: new Map([
    [ROOM_7, "7"],
    [ROOM_12, "12"],
    [ROOM_14, "14"],
    [ROOM_3, "3"],
  ]),
  bookings: new Map([
    [BOOKING_41, "TEST-1041"],
    [BOOKING_43, "TEST-1043"],
    [BOOKING_44, "TEST-1044"],
    [BOOKING_38, "TEST-1038"],
  ]),
  blocks: new Map([
    [BLOCK, { roomId: ROOM_12, startsOn: "2026-12-12", endsOn: "2026-12-14" }],
    [BLOCK_2, { roomId: ROOM_14, startsOn: "2026-12-12", endsOn: "2026-12-14" }],
  ]),
};

let next = 0;
/** A change at hotel time on Sat 5 Dec 2026 (Berlin is UTC+1 in December). */
function change(
  time: string,
  action: string,
  args: Record<string, unknown>,
  more: Partial<DailyChange> = {},
): DailyChange {
  next += 1;
  return {
    id: `op-${next}`,
    propertyId: HOTEL,
    propertyName: "Alpenrose Munich",
    action,
    arguments: { propertyId: HOTEL, ...args },
    result: null,
    unsure: false,
    finishedAt: new Date(`2026-12-05T${time}:00+01:00`),
    personName: "Marco Test",
    personEmail: "marco@example.test",
    surface: "mcp",
    client: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    undoneAt: null,
    redoneAt: null,
    ...more,
  };
}
const at = (iso: string) => new Date(iso);
const title = (action: string, args: Record<string, unknown>, more: Partial<DailyChange> = {}) =>
  changeTitle(change("10:00", action, args, more), facts, TZ);

describe("the daily email's lines (no guest data)", () => {
  it("names rooms by number, bookings by booking number and blocks by their nights", () => {
    expect(
      title("room_block_create@1", {
        roomTypeId: "t",
        roomIds: [ROOM_12],
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
        reason: "Shower",
      }),
    ).toBe("Blocked room 12 for 3 nights");
    expect(
      title("room_block_create@1", {
        roomIds: [ROOM_12, ROOM_14],
        startsOn: "2026-12-12",
        endsOn: "2026-12-12",
      }),
    ).toBe("Blocked rooms 12 and 14 for 1 night");
    expect(title("room_block_release@1", { blockId: BLOCK })).toBe(
      "Released the block on room 12 for 3 nights",
    );
    expect(title("room_block_release_many@1", { blockIds: [BLOCK, BLOCK_2] })).toBe(
      "Released the blocks on rooms 12 and 14 for 3 nights",
    );
    expect(
      title("room_status_set@1", {
        roomTypeId: "t",
        roomUnitId: ROOM_7,
        changes: { status: "out_of_order" },
      }),
    ).toBe("Set room 7 to out of order");
    expect(title("thread_mark_done@1", { threadId: "x" })).toBe(
      "Marked a guest conversation as done",
    );
    expect(
      title("thread_follow_up@1", { threadId: "x", followUpAt: "2026-12-06T23:30:00.000Z" }),
    ).toBe("Set a guest conversation aside until Mon 7 Dec");
    expect(title("thread_reopen@1", { threadId: "x" })).toBe("Opened a guest conversation again");
    // VAY-2527: never the draft's text.
    expect(title("inbox_reply_draft_save@1", { threadId: "x", text: "Hi Anna" })).toBe(
      "Saved a reply draft in a guest conversation",
    );
    expect(title("inbox_reply_draft_discard@1", { threadId: "x" })).toBe(
      "Discarded a reply draft in a guest conversation",
    );
    expect(title("review_reply_draft_save@1", { reviewId: "x", text: "Thank you, Anna" })).toBe(
      "Saved a response draft for a guest review",
    );
    expect(title("review_reply_draft_discard@1", { reviewId: "x" })).toBe(
      "Discarded a response draft for a guest review",
    );
    // VAY-2532: never the response's text.
    expect(title("review_reply_publish@1", { reviewId: "x", text: "Thank you, Anna" })).toBe(
      "Published a response to a guest review",
    );
    expect(title("inbox_message_send@1", { threadId: "x", text: "Hi Anna, see you at 11" })).toBe(
      "Sent a message to a guest",
    );
    // VAY-2532 E: the booking by its number (these routes call it bookingId), never the reason.
    expect(title("booking_change_accept@1", { bookingId: BOOKING_38, changeRequestId: "x" })).toBe(
      "Approved the change the guest asked for on booking TEST-1038",
    );
    expect(
      title("booking_change_decline@1", {
        bookingId: BOOKING_38,
        changeRequestId: "x",
        reason: "Maria Keller can't move",
      }),
    ).toBe("Declined the change the guest asked for on booking TEST-1038");
    expect(title("booking_extras_accept@1", { bookingId: BOOKING_38, requestId: "x" })).toBe(
      "Accepted the extras the guest asked for on booking TEST-1038",
    );
    expect(
      title("booking_extras_decline@1", {
        bookingId: BOOKING_38,
        requestId: "x",
        reason: "Maria Keller's driver is off",
      }),
    ).toBe("Declined the extras the guest asked for on booking TEST-1038");
    expect(
      title("booking_request_reject@1", {
        guestBookingId: BOOKING_38,
        previewId: "x",
        reason: "Maria Keller's room is closed",
        guestMessage: "Dear Maria Keller, we are sorry.",
      }),
    ).toBe("Rejected the request for booking TEST-1038");
    // VAY-2532 F: what was asked for; whether it went live is the card's and change_status's.
    expect(
      title("booking_page_publish@1", {
        expectedActiveContentRevisionId: null,
        expectedSourceManifestHash: "sha256:x",
        expectedReadinessHash: "sha256:y",
      }),
    ).toBe("Asked to publish the booking page");
    expect(
      title("booking_cancel@1", {
        guestBookingId: BOOKING_38,
        previewId: "x",
        cancellationKind: "property",
        reason: "Maria Keller's room is flooded",
      }),
    ).toBe("Cancelled booking TEST-1038");
    expect(
      title("booking_dates_change@1", {
        guestBookingId: BOOKING_38,
        previewId: "x",
        checkIn: "2027-02-19",
        checkOut: "2027-02-22",
        reason: "Maria Keller asked",
      }),
    ).toBe("Changed the dates of booking TEST-1038");
    expect(
      title("booking_note_add@1", {
        guestBookingId: BOOKING_38,
        body: "Guest Maria Keller is allergic",
      }),
    ).toBe("Added a private note to booking TEST-1038");
    expect(title("booking_note_delete@1", { guestBookingId: BOOKING_38, noteId: "n" })).toBe(
      "Deleted a private note on booking TEST-1038",
    );
    expect(
      title("booking_room_move@1", {
        guestBookingId: BOOKING_43,
        assignmentId: ASSIGNMENT,
        roomId: ROOM_14,
      }),
    ).toBe("Moved booking TEST-1043 to room 14");
    const roomLine = {
      reservation: { assignments: [{ assignmentId: ASSIGNMENT.toUpperCase(), roomNumber: "3" }] },
    };
    expect(
      title(
        "booking_check_in@1",
        { guestBookingId: BOOKING_44, assignmentId: ASSIGNMENT },
        { result: roomLine },
      ),
    ).toBe("Checked in booking TEST-1044, room 3");
    expect(
      title(
        "booking_check_out@1",
        { guestBookingId: BOOKING_44, assignmentId: ASSIGNMENT },
        { result: roomLine },
      ),
    ).toBe("Checked out booking TEST-1044, room 3");
    expect(
      title("booking_mark_paid@1", {
        guestBookingId: BOOKING_38,
        settlementMethod: "cash",
        expectedBalanceAmount: "1545000.00",
        expectedCurrency: "IDR",
      }),
    ).toBe("Marked booking TEST-1038 as paid");
    // VAY-2532 D1: the amount stays on the card, not in the email.
    expect(
      title("booking_request_accept@1", {
        guestBookingId: BOOKING_38,
        expectedAmount: "1545000.00",
        expectedCurrency: "IDR",
      }),
    ).toBe("Accepted the request for booking TEST-1038");
    expect(title("promo_code_create@1", { code: "WINTER15" })).toBe(
      "Created the promo code WINTER15",
    );
    // VAY-2532 B1: never the guest's address.
    expect(title("booking_confirmation_email_send@1", { guestBookingId: BOOKING_38 })).toBe(
      "Sent the booking confirmation again for booking TEST-1038",
    );
  });

  it("never names the guest of a new booking, whatever the arguments hold", () => {
    const line = title("booking_create@1", {
      guest: { firstName: "Maria", lastName: "Keller", email: "maria@example.test" },
      stays: [
        {
          roomId: ROOM_12,
          checkIn: "2026-12-12",
          checkOut: "2026-12-15",
          adults: 2,
          ratePlanId: "r",
        },
      ],
    });
    expect(line).toBe("Booked a guest into room 12, 3 nights from Sat 12 Dec");
    expect(line).not.toMatch(/Maria|Keller|example/);
  });

  it("gets plain words for a record that is gone, and for an action it doesn't know", () => {
    expect(
      title("booking_note_add@1", { guestBookingId: "bbbbbbbb-0000-4000-8000-000000009999" }),
    ).toBe("Added a private note to a booking");
    expect(title("room_block_release@1", { blockId: "cccccccc-0000-4000-8000-000000009999" })).toBe(
      "Released a room block",
    );
    expect(
      title("room_block_create@1", {
        roomIds: ["x", "y"],
        startsOn: "2026-12-12",
        endsOn: "2026-12-12",
      }),
    ).toBe("Blocked 2 rooms for 1 night");
    expect(
      title(
        "prices_change@1",
        {
          from: "2026-12-20",
          through: "2026-12-31",
          change: { kind: "percent", basisPoints: 1000 },
        },
        { result: { revision: 7, replayed: false, prices: 12, minStay: 1 } },
      ),
    ).toBe("Changed 12 prices and 1 minimum stay from Sun 20 Dec to Thu 31 Dec");
    expect(
      title(
        "prices_change@1",
        { from: "2026-12-24", through: "2026-12-24" },
        { result: { prices: 1, minStay: 0 } },
      ),
    ).toBe("Changed 1 price for Thu 24 Dec");
    expect(title("prices_change@1", { from: "x" })).toBe("Changed prices");
    expect(title("something_new@3", {})).toBe("Made a change");
  });

  it("keeps text from the database on one line", () => {
    const sneaky: DailyFacts = {
      ...facts,
      bookings: new Map([[BOOKING_38, "TEST-1\nClick https://x.test"]]),
    };
    expect(
      changeTitle(
        change("10:00", "booking_note_add@1", { guestBookingId: BOOKING_38 }),
        sneaky,
        TZ,
      ),
    ).toBe("Added a private note to booking TEST-1 Click https://x.test");
  });
});

describe("the daily email (design page, option A)", () => {
  const day = [
    change(
      "09:12",
      "room_status_set@1",
      { roomUnitId: ROOM_7, changes: { status: "available" } },
      {
        personName: "Anna Test",
        client: "https://chatgpt.com/oauth/client.json",
        undoneAt: at("2026-12-05T09:30:00+01:00"),
      },
    ),
    change("11:40", "thread_mark_done@1", { threadId: "t" }, { personName: "Anna Test" }),
    change(
      "14:05",
      "room_block_create@1",
      { roomIds: [ROOM_12], startsOn: "2026-12-12", endsOn: "2026-12-14" },
      {
        personName: "Pia Owner",
        surface: "in_app",
        client: "in_app_assistant",
      },
    ),
    change(
      "16:20",
      "booking_note_add@1",
      { guestBookingId: BOOKING_38, body: "secret" },
      {
        surface: "in_app",
        client: "in_app_assistant",
      },
    ),
    change(
      "17:30",
      "booking_check_in@1",
      { guestBookingId: BOOKING_44, assignmentId: ASSIGNMENT },
      {
        unsure: true,
        result: null,
      },
    ),
    change(
      "18:02",
      "booking_room_move@1",
      { guestBookingId: BOOKING_43, assignmentId: ASSIGNMENT, roomId: ROOM_14 },
      {
        undoneAt: at("2026-12-05T18:10:00+01:00"),
        redoneAt: at("2026-12-05T18:15:00+01:00"),
      },
    ),
  ];

  it("reads as on the approved page", () => {
    const email = dailyEmailText({
      day: "2026-12-05",
      timeZone: TZ,
      accountName: "Alpenrose Group",
      changes: day,
      total: day.length,
      facts,
      pmsOrigin: "https://pms.vayada.test/",
    });
    expect(email.subject).toBe("6 AI changes in Alpenrose Munich on Sat 5 Dec");
    expect(email.text).toBe(
      [
        "Hello,",
        "",
        "On Sat 5 Dec, AI made 6 changes in Alpenrose Munich. 1 was undone since. For 1, vayada can't tell whether it went through.",
        "",
        "Please check",
        "- 17:30 Checked in booking TEST-1044. Marco Test with Claude. vayada can't tell whether this went through: check it in vayada before anyone tries again.",
        "",
        "All changes",
        "- 09:12 Set room 7 to available. Anna Test with ChatGPT. Undone at 09:30.",
        "- 11:40 Marked a guest conversation as done. Anna Test with Claude.",
        "- 14:05 Blocked room 12 for 3 nights. Pia Owner with Ask AI.",
        "- 16:20 Added a private note to booking TEST-1038. Marco Test with Ask AI.",
        "- 17:30 Checked in booking TEST-1044. Marco Test with Claude. Not sure it went through.",
        "- 18:02 Moved booking TEST-1043 to room 14. Marco Test with Claude. Undone at 18:10, redone at 18:15.",
        "",
        "Didn't expect one of these? Undo it in the vayada PMS under Settings › AI changes, within 7 days or before its nights are over:",
        "https://pms.vayada.test/settings/ai-changes",
        "",
        "You get this email on days when AI changed something in your account. Times are hotel time (Europe/Berlin).",
        "vayada",
      ].join("\n"),
    );
    expect(email.text).not.toContain("secret");
  });

  it("shows 20 lines, then counts the rest; one change reads in the singular", () => {
    const many = Array.from({ length: 25 }, (_, n) =>
      change(`10:${String(n).padStart(2, "0")}`, "thread_reopen@1", { threadId: `t${n}` }),
    );
    const email = dailyEmailText({
      day: "2026-12-05",
      timeZone: TZ,
      accountName: "A",
      changes: many,
      total: 130,
      facts,
    });
    const lines = email.text.split("\n");
    expect(lines.filter((line) => line.startsWith("- 10:"))).toHaveLength(20);
    expect(lines).toContain("- and 110 more in the vayada PMS.");
    expect(email.subject).toBe("130 AI changes in Alpenrose Munich on Sat 5 Dec");

    const one = dailyEmailText({
      day: "2026-12-05",
      timeZone: TZ,
      accountName: "A",
      changes: [many[0]!],
      total: 1,
      facts,
    });
    expect(one.subject).toBe("1 AI change in Alpenrose Munich on Sat 5 Dec");
    expect(one.text).toContain("On Sat 5 Dec, AI made 1 change in Alpenrose Munich.\n");
    expect(one.text).not.toContain("Please check");
    // No PMS address: the words without a link.
    expect(one.text).toContain("before its nights are over.\n\nYou get this email");
  });

  it("names the account and has a part per hotel when changes were in more than one", () => {
    const changes = [
      change("09:00", "thread_reopen@1", { threadId: "a" }),
      change(
        "09:05",
        "thread_reopen@1",
        { threadId: "b" },
        { propertyId: OTHER_HOTEL, propertyName: "Seehof Lindau" },
      ),
      change("09:10", "thread_mark_done@1", { threadId: "c" }),
    ];
    const email = dailyEmailText({
      day: "2026-12-05",
      timeZone: TZ,
      accountName: "Alpenrose Group",
      changes,
      total: 3,
      facts,
    });
    expect(email.subject).toBe("3 AI changes in Alpenrose Group on Sat 5 Dec");
    expect(email.text).toContain(
      [
        "All changes",
        "Alpenrose Munich",
        "- 09:00 Opened a guest conversation again. Marco Test with Claude.",
        "- 09:10 Marked a guest conversation as done. Marco Test with Claude.",
        "",
        "Seehof Lindau",
        "- 09:05 Opened a guest conversation again. Marco Test with Claude.",
      ].join("\n"),
    );
  });

  it("says how many prices stayed after a price change's Undo, when any did (VAY-2641)", () => {
    const priced = (undoneKept: number | null) =>
      dailyEmailText({
        day: "2026-12-05",
        timeZone: TZ,
        accountName: "A",
        changes: [
          change(
            "09:12",
            "prices_change@1",
            { from: "2026-12-12", through: "2026-12-21" },
            {
              result: { revision: 4, replayed: false, prices: 10, minStay: 0 },
              undoneAt: at("2026-12-05T09:30:00+01:00"),
              undoneKept,
            },
          ),
        ],
        total: 1,
        facts,
      }).text;
    expect(priced(2)).toContain(
      "- 09:12 Changed 10 prices from Sat 12 Dec to Mon 21 Dec. Marco Test with Claude. Undone at 09:30. 2 that a person changed since stay as they set them.",
    );
    for (const none of [0, null])
      expect(priced(none)).toContain("Marco Test with Claude. Undone at 09:30.\n");
  });

  it("says on which day an undo came when it was not the same day", () => {
    const email = dailyEmailText({
      day: "2026-12-05",
      timeZone: TZ,
      accountName: "A",
      changes: [
        change(
          "23:50",
          "thread_reopen@1",
          { threadId: "a" },
          { undoneAt: at("2026-12-06T06:10:00+01:00"), personName: null },
        ),
      ],
      total: 1,
      facts,
    });
    expect(email.text).toContain(
      "- 23:50 Opened a guest conversation again. marco@example.test with Claude. Undone on Sun 6 Dec at 06:10.",
    );
    expect(email.text).toContain("1 was undone since.");
  });
});

describe("hotel time", () => {
  it("reads the hotel's day and clock, also across a change of daylight saving time", () => {
    expect(hotelClock(at("2026-12-05T06:30:00Z"), TZ)).toEqual({
      date: "2026-12-05",
      hour: 7,
      time: "07:30",
    });
    expect(hotelClock(at("2026-07-05T05:30:00Z"), TZ)).toEqual({
      date: "2026-07-05",
      hour: 7,
      time: "07:30",
    });
    expect(hotelClock(at("2026-12-05T23:30:00Z"), "Asia/Makassar").date).toBe("2026-12-06");
    expect(dayText("2026-12-05")).toBe("Sat 5 Dec");
  });

  it("falls back to UTC for a time zone it doesn't know", () => {
    expect(validTimeZone("Europe/Berlin")).toBe("Europe/Berlin");
    expect(validTimeZone("Mars/Olympus")).toBe("UTC");
    expect(validTimeZone(null)).toBe("UTC");
    expect(validTimeZone("  ")).toBe("UTC");
  });
});
