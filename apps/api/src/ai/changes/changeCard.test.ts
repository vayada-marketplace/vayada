// The Yes/No card's text (VAY-2524): written by vayada from the stored change and the records it
// names, for every change action there is.
import { describe, expect, it } from "vitest";

import { CHANGE_ACTIONS } from "../actions/registry.js";
import {
  CARD_WRITERS,
  CardReadError,
  CardTargetMissingError,
  cardSha256,
  changeArgumentProblem,
  changeLimitProblem,
  dateTimeText,
  listText,
  nightsText,
  undoKeptText,
  writeChangeCard,
  type CardBookedTerms,
  type CardBooking,
  type CardBookingPayment,
  type CardBookingRoom,
  type CardChangeRequest,
  type CardExtrasRequest,
  type CardHostActionPreview,
  type CardPublication,
  type CardPublicationOperation,
  type CardReader,
  type CardReview,
  type CardRoomBlock,
} from "./changeCard.js";

const P = "cccccccc-0000-4000-8000-000000000001";
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const SUITE = "eeeeeeee-0000-4000-8000-000000000002";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const R14 = "ffffffff-0000-4000-8000-000000000014";
const BLOCK = "abababab-0000-4000-8000-000000000001";
const THREAD = "acacacac-0000-4000-8000-000000000001";
const BOOKING = "adadadad-0000-4000-8000-000000000001";
const LINE = "afafafaf-0000-4000-8000-000000000001";
const LINE2 = "afafafaf-0000-4000-8000-000000000002";
const LINE_VERSION = "2026-12-08T10:00:00.123Z";
/** Breakfast on two nights: one selection per night, of one add-on. */
const BREAKFAST = "a0a0a0a0-0000-4000-8000-000000000001";
const BREAKFAST2 = "a0a0a0a0-0000-4000-8000-000000000003";
const TRANSFER = "a0a0a0a0-0000-4000-8000-000000000002";
const BREAKFAST_ADDON = "a1a1a1a1-0000-4000-8000-000000000001";
const TRANSFER_ADDON = "a1a1a1a1-0000-4000-8000-000000000002";
const NOW = new Date("2026-12-09T09:40:00Z");

function reader(overrides: Partial<CardReader> = {}): CardReader {
  return {
    async rooms() {
      return [
        // One room type, one rooms revision.
        {
          roomId: R12,
          roomTypeId: DELUXE,
          roomNumber: "12",
          status: "available",
          roomUnitsRevision: 7,
        },
        {
          roomId: R14,
          roomTypeId: DELUXE,
          roomNumber: "14",
          status: "maintenance",
          roomUnitsRevision: 7,
        },
      ];
    },
    async roomTypeNames() {
      return new Map([
        [DELUXE, "Deluxe Double"],
        [SUITE, "Garden Suite"],
      ]);
    },
    async roomBlock(): Promise<CardRoomBlock | null> {
      return {
        version: "3",
        roomTypeId: DELUXE,
        roomId: R12,
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
        blockedCount: 1,
        status: "active",
      };
    },
    async linkedRoomTypeIds() {
      return [];
    },
    async thread() {
      return {
        version: 4,
        guestName: "Anna Keller",
        channel: "ota" as const,
        providerChannel: "Airbnb",
        lastMessageAt: "2026-12-09T08:00:00.000Z",
      };
    },
    async review(_propertyId: string, reviewId: string) {
      return reviewId === "dddddddd-0000-4000-8000-0000000000e1"
        ? {
            guestName: "Anna Keller",
            channel: "booking.com",
            rating: "9.0",
            reviewedAt: "2026-12-05T08:00:00.000Z",
          }
        : null;
    },
    async booking() {
      return {
        guestName: "Anna Keller",
        reference: "VAY-1042",
        status: "confirmed",
        checkIn: "2026-12-12",
        checkOut: "2026-12-15",
        rooms: [
          {
            assignmentId: LINE,
            roomTypeId: DELUXE,
            roomId: R12,
            roomNumber: "12",
            status: "assigned",
            version: LINE_VERSION,
            stay: null,
          },
          {
            assignmentId: LINE2,
            roomTypeId: DELUXE,
            roomId: null,
            roomNumber: null,
            status: "pending",
            version: LINE_VERSION,
            stay: null,
          },
        ],
        addOns: [
          { selectionId: BREAKFAST, addonId: BREAKFAST_ADDON, name: "Breakfast" },
          { selectionId: BREAKFAST2, addonId: BREAKFAST_ADDON, name: "Breakfast" },
          { selectionId: TRANSFER, addonId: TRANSFER_ADDON, name: "Airport transfer" },
        ],
      };
    },
    ...overrides,
  };
}

/** The test booking with each of its rooms changed. */
const bookingRooms = (change: (room: CardBookingRoom) => CardBookingRoom) =>
  reader({
    booking: async () => {
      const booking = (await reader().booking(P, BOOKING))!;
      return { ...booking, rooms: booking.rooms.map(change) };
    },
  });

const write = (
  action: string,
  args: Record<string, unknown>,
  read = reader(),
  waiting = true,
  now = NOW,
) => writeChangeCard(action, { propertyId: P, arguments: args, reader: read, now, waiting });

describe("the Yes/No card (VAY-2524)", () => {
  it("has a card for every change action, so none is ever asked without one", () => {
    expect(CHANGE_ACTIONS.map((action) => action.key).sort()).toEqual(
      Object.keys(CARD_WRITERS).sort(),
    );
  });

  it("writes nights and lists the way people read them", () => {
    expect(nightsText("2026-12-12", "2026-12-14", NOW)).toBe("Sat 12, Sun 13 and Mon 14 Dec");
    expect(nightsText("2026-11-30", "2026-12-01", NOW)).toBe("Mon 30 Nov and Tue 1 Dec");
    expect(nightsText("2026-12-31", "2027-01-01", NOW)).toBe("Thu 31 Dec and Fri 1 Jan 2027");
    expect(nightsText("2026-12-12", "2026-12-12", NOW)).toBe("Sat 12 Dec");
    // More than a week: from and to, with the year when it is not this year.
    expect(nightsText("2026-12-20", "2027-01-02", NOW)).toBe("Sun 20 Dec to Sat 2 Jan 2027");
    expect(dateTimeText("2026-12-14T09:00:00.000Z", NOW)).toBe("Mon 14 Dec, 09:00 UTC");
    expect(listText(["1"])).toBe("1");
    expect(listText(["1", "2"])).toBe("1 and 2");
    expect(listText(["1", "2", "3", "4", "5", "6", "7"])).toBe("1, 2, 3, 4 and 3 more");
    // After a price Undo: one price that stayed is singular.
    expect(undoKeptText(1)).toBe("1 that a person changed since stays as they set it");
    expect(undoKeptText(2)).toBe("2 that a person changed since stay as they set them");
    // A last night before the first is no change anyone asked for.
    expect(() => nightsText("2026-12-14", "2026-12-12", NOW)).toThrow(CardTargetMissingError);
  });

  it("blocks rooms: which rooms, which nights, why, and what else happens", async () => {
    const args = {
      propertyId: P,
      roomTypeId: DELUXE,
      roomIds: [R12],
      startsOn: "2026-12-12",
      endsOn: "2026-12-14",
      reason: "Maintenance: shower repair",
    };
    expect(await write("room_block_create@1", args)).toEqual({
      question: "Block room 12 for 3 nights?",
      doneTitle: "Blocked room 12 for 3 nights",
      yesLabel: "Yes, block room 12",
      details: [
        { label: "Room", value: "12 · Deluxe Double" },
        { label: "Nights", value: "Sat 12, Sun 13 and Mon 14 Dec" },
        { label: "Reason", value: "Maintenance: shower repair" },
      ],
      effects: [
        "Guests can't book room 12 on these nights.",
        "If channels are connected, they get the new availability.",
      ],
    });
    const two = await write("room_block_create@1", {
      ...args,
      roomIds: [R12, R14],
      endsOn: "2026-12-12",
      reason: undefined,
    });
    expect(two).toMatchObject({
      question: "Block rooms 12 and 14 for 1 night?",
      yesLabel: "Yes, block 2 rooms",
      details: [
        { label: "Rooms", value: "12 and 14 · Deluxe Double" },
        { label: "Nights", value: "Sat 12 Dec" },
      ],
    });
    // A room named twice is blocked once (the route removes the repeat), in any letter case.
    expect(
      await write("room_block_create@1", {
        ...args,
        roomTypeId: DELUXE.toUpperCase(),
        roomIds: [R12, R12.toUpperCase()],
      }),
    ).toMatchObject({ question: "Block room 12 for 3 nights?", yesLabel: "Yes, block room 12" });
    // Room types that share rooms with this one are named.
    expect(
      await write("room_block_create@1", args, reader({ linkedRoomTypeIds: async () => [SUITE] })),
    ).toMatchObject({
      effects: [
        "Guests can't book room 12 on these nights.",
        "Linked room types share these rooms, so their availability changes too: Garden Suite.",
        "If channels are connected, they get the new availability.",
      ],
    });
    // The linked line never makes a card unanswerable: groups the person can't read, or a type
    // whose name can't be read, give the line without names; a failed read still fails.
    const effectsWith = async (linked: Partial<CardReader>) =>
      (await write("room_block_create@1", args, reader(linked))).effects;
    expect(
      await effectsWith({
        linkedRoomTypeIds: async () => {
          throw new CardReadError("not_allowed");
        },
      }),
    ).toContain("If linked room types share these rooms, their availability changes too.");
    expect(
      await effectsWith({
        linkedRoomTypeIds: async () => ["eeeeeeee-0000-4000-8000-000000000099"],
      }),
    ).toContain("Linked room types share these rooms, so their availability changes too.");
    await expect(
      effectsWith({
        linkedRoomTypeIds: async () => {
          throw new CardReadError("unavailable");
        },
      }),
    ).rejects.toMatchObject({ reason: "unavailable" });
    // A last night before the first is refused when the AI asks, never shown.
    expect(changeArgumentProblem("room_block_create@1", { ...args, endsOn: "2026-12-11" })).toBe(
      "endsOn: must not be before startsOn",
    );
    expect(changeArgumentProblem("room_block_create@1", args)).toBeNull();
    // A room that is gone, or not of that room type: the change is no longer what was asked.
    await expect(
      write("room_block_create@1", { ...args, roomIds: ["ffffffff-0000-4000-8000-000000000099"] }),
    ).rejects.toThrow(CardTargetMissingError);
    await expect(write("room_block_create@1", { ...args, roomTypeId: SUITE })).rejects.toThrow(
      CardTargetMissingError,
    );
  });

  it("releases a block, of one room or of some rooms of a room type", async () => {
    const args = { propertyId: P, blockId: BLOCK, expectedVersion: "3" };
    expect(await write("room_block_release@1", args)).toEqual({
      question: "Release the block on room 12 for 3 nights?",
      doneTitle: "Released the block on room 12 for 3 nights",
      yesLabel: "Yes, release the block",
      details: [
        { label: "Room", value: "12 · Deluxe Double" },
        { label: "Nights", value: "Sat 12, Sun 13 and Mon 14 Dec" },
      ],
      effects: [
        "Guests can book room 12 on these nights again.",
        "If channels are connected, they get the new availability.",
      ],
    });
    const typeBlock: CardRoomBlock = {
      version: "3",
      roomTypeId: SUITE,
      roomId: null,
      startsOn: "2026-12-12",
      endsOn: "2026-12-12",
      blockedCount: 2,
      status: "active",
    };
    expect(
      await write("room_block_release@1", args, reader({ roomBlock: async () => typeBlock })),
    ).toMatchObject({
      question: "Release the block on 2 rooms of Garden Suite for 1 night?",
      details: [{ label: "Rooms", value: "2 rooms of Garden Suite" }, expect.anything()],
    });
    // Released meanwhile: nothing left to release while it waits; its title still reads after.
    const released = reader({ roomBlock: async () => ({ ...typeBlock, status: "released" }) });
    await expect(write("room_block_release@1", args, released)).rejects.toThrow(
      CardTargetMissingError,
    );
    expect(await write("room_block_release@1", args, released, false)).toMatchObject({
      doneTitle: "Released the block on 2 rooms of Garden Suite for 1 night",
    });
    await expect(
      write("room_block_release@1", args, reader({ roomBlock: async () => null })),
    ).rejects.toThrow(CardTargetMissingError);
    // However long the block, the card counts every night and names the real last one.
    const long = reader({
      roomBlock: async () => ({ ...typeBlock, startsOn: "2026-01-01", endsOn: "2027-12-31" }),
    });
    expect(await write("room_block_release@1", args, long)).toMatchObject({
      question: "Release the block on 2 rooms of Garden Suite for 730 nights?",
      details: [expect.anything(), { label: "Nights", value: "Thu 1 Jan to Fri 31 Dec 2027" }],
    });
  });

  it("releases the blocks of a block made on several rooms (Undo), all or none", async () => {
    const BLOCK_14 = "abababab-0000-4000-8000-000000000014";
    const blocks = reader({
      roomBlock: async (_property, blockId) => ({
        version: blockId === BLOCK ? "3" : "5",
        roomTypeId: DELUXE,
        roomId: blockId === BLOCK ? R12 : R14,
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
        blockedCount: 1,
        status: "active",
      }),
    });
    const args = { propertyId: P, blockIds: [BLOCK, BLOCK_14], expectedVersions: ["3", "5"] };
    expect(await write("room_block_release_many@1", args, blocks)).toEqual({
      question: "Release the blocks on rooms 12 and 14 for 3 nights?",
      doneTitle: "Released the blocks on rooms 12 and 14 for 3 nights",
      yesLabel: "Yes, release the blocks",
      details: [
        { label: "Rooms", value: "12 and 14 · Deluxe Double" },
        { label: "Nights", value: "Sat 12, Sun 13 and Mon 14 Dec" },
      ],
      effects: [
        "Guests can book rooms 12 and 14 on these nights again.",
        "Only if nobody changed any of these blocks since.",
        "If channels are connected, they get the new availability.",
      ],
    });
    // One of them changed while it waits: not what Undo would release; afterwards it still reads.
    const moved = { ...args, expectedVersions: ["3", "4"] };
    await expect(write("room_block_release_many@1", moved, blocks)).rejects.toThrow(
      CardTargetMissingError,
    );
    expect(await write("room_block_release_many@1", moved, blocks, false)).toMatchObject({
      doneTitle: "Released the blocks on rooms 12 and 14 for 3 nights",
    });
    await expect(
      write("room_block_release_many@1", args, reader({ roomBlock: async () => null })),
    ).rejects.toThrow(CardTargetMissingError);
  });

  it("sets a room's state, saying what it is now", async () => {
    const args = {
      propertyId: P,
      roomTypeId: DELUXE,
      roomUnitId: R14,
      expectedRevision: 7,
      changes: { status: "available" },
    };
    expect(await write("room_status_set@1", args)).toEqual({
      question: "Set room 14 to available?",
      doneTitle: "Set room 14 to available",
      yesLabel: "Yes, set it to available",
      details: [
        { label: "Room", value: "14 · Deluxe Double" },
        { label: "Now", value: "maintenance" },
        { label: "New", value: "available" },
      ],
      effects: ["Guests can be given room 14 again.", "Bookings and prices don't change."],
    });
    expect(
      await write("room_status_set@1", {
        ...args,
        roomUnitId: R12,
        changes: { status: "out_of_order" },
      }),
    ).toMatchObject({
      question: "Set room 12 to out of order?",
      effects: ["Guests can't be given room 12 while it is out of order.", expect.any(String)],
    });
  });

  it("shows a reply draft saved without a Yes, and its Undo (VAY-2527)", async () => {
    const args = {
      propertyId: P,
      threadId: THREAD,
      text: "  Your pickup on Sat 12 Dec is booked for 13:30.  ",
      expectedThreadVersion: 4,
    };
    expect(await write("inbox_reply_draft_save@1", args)).toEqual({
      question: "Save a reply draft in the conversation with Anna Keller?",
      doneTitle: "Saved a reply draft in the conversation with Anna Keller",
      yesLabel: "Yes, save the draft",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Airbnb" },
        { label: "Last message", value: "Wed 9 Dec, 08:00 UTC" },
        { label: "Draft", value: "Your pickup on Sat 12 Dec is booked for 13:30." },
      ],
      effects: [
        "Nobody has sent it: a person reads it in the Inbox and presses Send.",
        "The guest is not told.",
      ],
    });
    expect(
      await write("inbox_reply_draft_discard@1", {
        propertyId: P,
        threadId: THREAD,
        draftId: "cdcdcdcd-0000-4000-8000-0000000000d1",
      }),
    ).toMatchObject({
      doneTitle: "Discarded the reply draft in the conversation with Anna Keller",
      effects: ["Nobody had sent it.", "The guest is not told."],
    });
  });

  it("shows a message to a guest, sent only after the Yes (VAY-2532 card C)", async () => {
    const args = {
      propertyId: P,
      threadId: THREAD,
      text: "  Hi Anna,\nEarly check-in at 11:00 is fine.  ",
      expectedThreadVersion: 4,
    };
    expect(await write("inbox_message_send@1", args)).toEqual({
      question: "Send this message to Anna Keller?",
      doneTitle: "Sent a message to Anna Keller",
      yesLabel: "Yes, send it",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Airbnb" },
        { label: "Last message", value: "Wed 9 Dec, 08:00 UTC" },
        { label: "Message", value: "Hi Anna,\nEarly check-in at 11:00 is fine." },
      ],
      // The guest is told: no "The guest is not told." line.
      effects: ["Airbnb passes it on to Anna Keller at once. It can't be taken back."],
    });
    const thread = async () => (await reader().thread(P, THREAD))!;
    const byEmail = reader({
      thread: async () => ({ ...(await thread()), channel: "email", providerChannel: null }),
    });
    expect((await write("inbox_message_send@1", args, byEmail)).effects).toEqual([
      "It reaches Anna Keller by email at once. It can't be taken back.",
    ]);
    const unnamed = reader({
      thread: async () => ({ ...(await thread()), guestName: null, providerChannel: "somewhere" }),
    });
    expect(await write("inbox_message_send@1", args, unnamed)).toMatchObject({
      question: "Send this message to the guest?",
      doneTitle: "Sent a message to the guest",
      effects: ["The booking channel passes it on to the guest at once. It can't be taken back."],
    });
    // While it waits, a draft saved in the conversation (or a new message there) closes the card:
    // an AI app's message never goes past a draft that waits for a person.
    const drafted = reader({ thread: async () => ({ ...(await thread()), draftWaiting: true }) });
    await expect(write("inbox_message_send@1", args, drafted)).rejects.toThrow(
      CardTargetMissingError,
    );
    // So does a conversation the Inbox can no longer answer (it would hold the message).
    const held = reader({ thread: async () => ({ ...(await thread()), replyReady: false }) });
    await expect(write("inbox_message_send@1", args, held)).rejects.toThrow(CardTargetMissingError);
    const ready = reader({ thread: async () => ({ ...(await thread()), replyReady: true }) });
    expect((await write("inbox_message_send@1", args, ready)).yesLabel).toBe("Yes, send it");
    const moved = reader({ thread: async () => ({ ...(await thread()), version: 5 }) });
    await expect(write("inbox_message_send@1", args, moved)).rejects.toThrow(
      CardTargetMissingError,
    );
    // Once answered, the card still reads (the send itself moves the conversation on).
    expect((await write("inbox_message_send@1", args, moved, false)).doneTitle).toBe(
      "Sent a message to Anna Keller",
    );
    expect((await write("inbox_message_send@1", args, drafted, false)).doneTitle).toBe(
      "Sent a message to Anna Keller",
    );
  });

  it("answers a guest's change request from vayada's booking page (VAY-2532 E)", async () => {
    const REQUEST = "aeaeaeae-0000-4000-8000-000000000001";
    const request: CardChangeRequest = {
      id: REQUEST,
      status: "pending",
      fromChannel: false,
      requestedCheckIn: "2026-12-13",
      requestedCheckOut: "2026-12-16",
      oldAddonIds: [BREAKFAST_ADDON],
      requestedAddonIds: [BREAKFAST_ADDON],
      requestedAddonNames: ["Breakfast"],
      priceDifference: 0,
      currency: "IDR",
    };
    const asking = (change: Partial<CardChangeRequest> = {}) =>
      reader({ changeRequest: async () => ({ ...request, ...change }) });
    const accept = { propertyId: P, bookingId: BOOKING, changeRequestId: REQUEST.toUpperCase() };
    expect(await write("booking_change_accept@1", accept, asking())).toEqual({
      question: "Move Anna Keller's stay to the dates they asked for?",
      doneTitle: "Moved Anna Keller's stay to Sun 13 to Wed 16 Dec",
      yesLabel: "Yes, approve the change",
      details: [
        { label: "Booking", value: "VAY-1042" },
        { label: "Now", value: "3 nights, Sat 12 to Tue 15 Dec" },
        { label: "New", value: "3 nights, Sun 13 to Wed 16 Dec" },
        { label: "Price", value: "No change" },
      ],
      effects: [
        "The old nights are free again.",
        "Anna Keller sees the new dates on their booking page.",
      ],
    });
    // The difference is paid at the property; changed extras are named.
    const dearer = asking({
      priceDifference: 515000,
      requestedAddonIds: [BREAKFAST_ADDON, TRANSFER_ADDON],
      requestedAddonNames: ["Breakfast", "Airport transfer"],
    });
    expect((await write("booking_change_accept@1", accept, dearer)).details.slice(3)).toEqual([
      { label: "Extras", value: "Breakfast and Airport transfer" },
      { label: "Price", value: "+IDR 515,000.00, added to the pay-at-property balance" },
    ]);
    const cheaper = asking({
      priceDifference: -42.5,
      currency: "EUR",
      requestedAddonIds: [],
      requestedAddonNames: [],
    });
    expect((await write("booking_change_accept@1", accept, cheaper)).details.slice(3)).toEqual([
      { label: "Extras", value: "None" },
      { label: "Price", value: "-EUR 42.50, taken off the pay-at-property balance" },
    ]);

    const decline = { ...accept, reason: "  We are fully booked on Tue 15 Dec.  " };
    expect(await write("booking_change_decline@1", decline, asking())).toEqual({
      question: "Decline Anna Keller's change request?",
      doneTitle: "Declined Anna Keller's change request",
      yesLabel: "Yes, decline it",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Asked for", value: "3 nights, Sun 13 to Wed 16 Dec" },
        { label: "Reason", value: "We are fully booked on Tue 15 Dec." },
      ],
      effects: [
        "The booking stays as it is.",
        "Anna Keller sees the answer and the reason on their booking page.",
      ],
    });
    const unnamed = reader({
      booking: async () => ({ ...(await reader().booking(P, BOOKING))!, guestName: " " }),
      changeRequest: async () => request,
    });
    expect(await write("booking_change_decline@1", accept, unnamed)).toMatchObject({
      question: "Decline the guest's change request?",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Asked for", value: "3 nights, Sun 13 to Wed 16 Dec" },
      ],
      effects: ["The booking stays as it is.", "The guest sees the answer on their booking page."],
    });

    // While it waits: a request answered or withdrawn, another one, or one from a channel closes
    // the card; so does a booking or request that is gone.
    for (const [read, why] of [
      [asking({ status: "approved" }), "answered"],
      [asking({ status: "cancelled" }), "withdrawn"],
      [asking({ id: "aeaeaeae-0000-4000-8000-000000000002" }), "another request"],
      [asking({ fromChannel: true }), "a channel's"],
      [reader({ changeRequest: async () => null }), "none"],
      [reader({ booking: async () => null, changeRequest: async () => request }), "no booking"],
      [reader(), "no reader"],
    ] as const) {
      for (const key of ["booking_change_accept@1", "booking_change_decline@1"]) {
        await expect(write(key, decline, read), `${key} ${why}`).rejects.toThrow(
          CardTargetMissingError,
        );
      }
    }
    // Once answered, the card still reads.
    expect(
      (await write("booking_change_accept@1", accept, asking({ status: "approved" }), false))
        .doneTitle,
    ).toBe("Moved Anna Keller's stay to Sun 13 to Wed 16 Dec");
    // The guest asked again since: the answered card keeps its title, without the new request.
    const again = asking({ id: "aeaeaeae-0000-4000-8000-000000000002" });
    expect(await write("booking_change_accept@1", accept, again, false)).toMatchObject({
      doneTitle: "Moved Anna Keller's stay to the dates they asked for",
      details: [{ label: "Booking", value: "VAY-1042" }],
    });
    const declined = await write("booking_change_decline@1", decline, again, false);
    expect(declined.doneTitle).toBe("Declined Anna Keller's change request");
    expect(declined.details.map((detail) => detail.label)).toEqual(["Booking", "Reason"]);
  });

  it("answers the extras a guest asked for after booking (VAY-2532 E3/E4)", async () => {
    const REQUEST = "aeaeaeae-0000-4000-8000-0000000000e1";
    const waiting: CardExtrasRequest = {
      id: REQUEST,
      status: "pending",
      extras: [
        {
          name: "Airport transfer",
          pricingModel: "per_stay",
          unitMinor: "35000000",
          currency: "IDR",
          guests: 2,
          nights: 3,
        },
        {
          name: "Breakfast",
          pricingModel: "per_guest",
          unitMinor: "12000000",
          currency: "IDR",
          guests: 2,
          nights: 3,
        },
      ],
      totalMinor: "59000000",
      currency: "IDR",
    };
    const answered: CardExtrasRequest = {
      ...waiting,
      id: "aeaeaeae-0000-4000-8000-0000000000e0",
      status: "declined",
    };
    const asking = (change: Partial<CardExtrasRequest> = {}, hasEmail = true) =>
      reader({
        booking: async () => ({
          ...(await reader().booking(P, BOOKING))!,
          guestHasEmail: hasEmail,
        }),
        extrasRequests: async () => [answered, { ...waiting, ...change }],
      });
    const accept = { propertyId: P, bookingId: BOOKING, requestId: REQUEST.toUpperCase() };
    const extras = {
      label: "Extras",
      value:
        "Airport transfer · IDR 350,000.00 per stay\nBreakfast · IDR 120,000.00 per guest · 2 guests",
    };
    expect(await write("booking_extras_accept@1", accept, asking())).toEqual({
      question: "Accept the extras Anna Keller asked for?",
      doneTitle: "Accepted the extras Anna Keller asked for",
      yesLabel: "Yes, accept the extras",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        extras,
        { label: "To charge", value: "IDR 590,000.00 at check-in" },
      ],
      effects: [
        "Anna Keller gets an email.",
        "The booking total doesn't change: charge the extras at check-in.",
      ],
    });
    const decline = { ...accept, reason: "  No driver is free on Sat 12 Dec.  " };
    expect(await write("booking_extras_decline@1", decline, asking())).toEqual({
      question: "Decline the extras Anna Keller asked for?",
      doneTitle: "Declined the extras Anna Keller asked for",
      yesLabel: "Yes, decline them",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        extras,
        { label: "Reason", value: "No driver is free on Sat 12 Dec." },
      ],
      effects: ["Anna Keller gets an email with the reason."],
    });
    expect((await write("booking_extras_decline@1", accept, asking())).effects).toEqual([
      "Anna Keller gets an email.",
    ]);
    // No email address on the booking: the card says so.
    for (const key of ["booking_extras_accept@1", "booking_extras_decline@1"]) {
      expect((await write(key, decline, asking({}, false))).effects[0], key).toBe(
        "No email goes to the guest: the booking has no email address.",
      );
    }
    // Per night, per guest per night (with the counts the total is for), and EUR's cents.
    const counts = { guests: 2, nights: 3 };
    const euro = asking({
      extras: [
        {
          name: "Parking",
          pricingModel: "per_night",
          unitMinor: "1500",
          currency: "EUR",
          ...counts,
        },
        {
          name: "Dinner\n  for two",
          pricingModel: "per_guest_night",
          unitMinor: "2950",
          currency: "EUR",
          ...counts,
        },
      ],
      totalMinor: "22200",
      currency: "EUR",
    });
    expect((await write("booking_extras_accept@1", accept, euro)).details.slice(1)).toEqual([
      {
        label: "Extras",
        value:
          "Parking · EUR 15.00 per night · 3 nights\n" +
          "Dinner for two · EUR 29.50 per guest per night · 2 guests · 3 nights",
      },
      { label: "To charge", value: "EUR 222.00 at check-in" },
    ]);
    // A guest without a name.
    const unnamed = reader({
      booking: async () => ({ ...(await reader().booking(P, BOOKING))!, guestName: " " }),
      extrasRequests: async () => [waiting],
    });
    expect(await write("booking_extras_accept@1", accept, unnamed)).toMatchObject({
      question: "Accept the extras the guest asked for?",
      effects: ["The guest gets an email.", expect.any(String)],
    });
    // While it waits, the card closes once the extras were answered, withdrawn or are gone.
    for (const [read, why] of [
      [asking({ status: "accepted" }), "answered"],
      [asking({ status: "canceled" }), "withdrawn"],
      [asking({ id: "aeaeaeae-0000-4000-8000-0000000000e2" }), "another request"],
      [reader({ extrasRequests: async () => [] }), "none"],
      [reader({ booking: async () => null, extrasRequests: async () => [waiting] }), "no booking"],
      [
        reader({
          booking: async () => ({ ...(await reader().booking(P, BOOKING))!, status: "cancelled" }),
          extrasRequests: async () => [waiting],
        }),
        "a cancelled stay",
      ],
      [reader(), "no reader"],
    ] as const) {
      for (const key of ["booking_extras_accept@1", "booking_extras_decline@1"]) {
        await expect(write(key, decline, read), `${key} ${why}`).rejects.toThrow(
          CardTargetMissingError,
        );
      }
    }
    // Once answered, the card still reads, also after the guest asked again.
    expect(
      (await write("booking_extras_accept@1", accept, asking({ status: "accepted" }), false))
        .doneTitle,
    ).toBe("Accepted the extras Anna Keller asked for");
    const again = reader({
      extrasRequests: async () => [
        { ...waiting, status: "declined" },
        { ...waiting, id: "aeaeaeae-0000-4000-8000-0000000000e2" },
      ],
    });
    expect((await write("booking_extras_decline@1", decline, again, false)).doneTitle).toBe(
      "Declined the extras Anna Keller asked for",
    );
  });

  it("rejects a booking request: the card shows vayada's preview of it (VAY-2532 D2)", async () => {
    const PREVIEW = "a0a0a0a0-0000-4000-8000-0000000000f1";
    const held: CardHostActionPreview = {
      action: "reject",
      reason: "Room closed for repairs",
      guestMessage: "Dear Anna Keller,\nwe are very sorry: the room is closed on these dates.",
      cancellationKind: null,
      payment: "authorization_void",
      inventory: "release",
      currency: "IDR",
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" },
      total: { before: "1545000.00", after: "1545000.00" },
      terms: null,
      cardRefund: null,
      cancellationOutcome: null,
      expiresAt: "2026-12-09T09:50:00.000Z",
    };
    const asked: unknown[][] = [];
    const waiting = async () => ({
      ...(await reader().booking(P, BOOKING))!,
      status: "pending_payment",
    });
    const previewing = (
      preview: Partial<CardHostActionPreview> | null = {},
      hasEmail = true,
      status = "pending_payment",
    ) =>
      reader({
        booking: async () => ({ ...(await waiting()), status, guestHasEmail: hasEmail }),
        hostActionPreview: async (...read) => {
          asked.push(read);
          return preview && { ...held, ...preview };
        },
      });
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      previewId: PREVIEW,
      reason: "Room closed for repairs",
      guestMessage: "Dear Anna Keller,\nwe are very sorry: the room is closed on these dates.",
    };
    expect(await write("booking_request_reject@1", args, previewing())).toEqual({
      question: "Reject Anna Keller's booking request?",
      doneTitle: "Rejected Anna Keller's booking request",
      yesLabel: "Yes, reject it",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Reason", value: "Room closed for repairs" },
        {
          label: "Message",
          value: "Dear Anna Keller,\nwe are very sorry: the room is closed on these dates.",
        },
      ],
      effects: [
        "The hold on Anna Keller's card is released. Nothing is charged.",
        "The nights are free again.",
        "Anna Keller gets an email that the request was declined, with the message above.",
        "Only your team sees the reason; the guest never does.",
      ],
    });
    // The preview the AI asked with, of this booking.
    expect(asked.at(-1)).toEqual([P, BOOKING, PREVIEW]);
    // Nothing paid, no message, no email address.
    expect(
      (
        await write(
          "booking_request_reject@1",
          args,
          previewing({ payment: "no_payment_received", guestMessage: null }, false),
        )
      ).effects,
    ).toEqual([
      "Nothing was paid, so no money moves.",
      "The nights are free again.",
      "No email goes to the guest: the booking has no email address.",
      "Only your team sees the reason; the guest never does.",
    ]);
    expect(
      (await write("booking_request_reject@1", args, previewing({ guestMessage: null })))
        .details[2],
    ).toEqual({ label: "Message", value: "No message" });
    // A card refund, in its currency.
    expect(
      (
        await write(
          "booking_request_reject@1",
          args,
          previewing({
            payment: "card_refund",
            cardRefund: { paidMinor: "154500000", refundMinor: "154500000", currency: "IDR" },
          }),
        )
      ).effects[0],
    ).toBe("IDR 1,545,000.00 goes back to Anna Keller's card. Stripe keeps its fee.");
    // A guest without a name.
    const unnamed = reader({
      booking: async () => ({ ...(await waiting()), guestName: " " }),
      hostActionPreview: async () => held,
    });
    expect(await write("booking_request_reject@1", args, unnamed)).toMatchObject({
      question: "Reject booking request VAY-1042?",
      effects: [
        "The hold on the guest's card is released. Nothing is charged.",
        "The nights are free again.",
        "The guest gets an email that the request was declined, with the message above.",
        expect.any(String),
      ],
    });
    // While it waits, the card closes once the booking was answered, cancelled or expired, or the
    // preview is gone or is not this reject.
    for (const [read, why] of [
      [previewing({}, true, "confirmed"), "accepted meanwhile"],
      [previewing({}, true, "declined"), "rejected meanwhile"],
      [previewing({}, true, "expired"), "expired meanwhile"],
      [previewing(null), "expired or someone else's"],
      [previewing({ action: "cancel" }), "another action"],
      [previewing({ payment: "card_refund" }), "a refund without its amount"],
      [previewing({ payment: "something_new" }), "a payment the card can't name"],
      [reader({ booking: async () => null, hostActionPreview: async () => held }), "no booking"],
    ] as const) {
      await expect(write("booking_request_reject@1", args, read), why).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // A reader without the preview read can't write it.
    await expect(
      write("booking_request_reject@1", args, reader({ booking: waiting })),
    ).rejects.toThrow(CardReadError);
    // Once answered, only the booking is read: the preview may be gone by then.
    expect(
      await write("booking_request_reject@1", args, previewing(null, true, "declined"), false),
    ).toEqual({
      question: "Reject Anna Keller's booking request?",
      doneTitle: "Rejected Anna Keller's booking request",
      yesLabel: "Yes, reject it",
      details: [{ label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" }],
      effects: [],
    });
  });

  it("cancels a booking: the card shows vayada's preview, and who asked decides the money (VAY-2560)", async () => {
    const PREVIEW = "a0a0a0a0-0000-4000-8000-0000000000c1";
    const MESSAGE = "Dear Anna Keller,\nwe are very sorry: a water leak means we can't host you.";
    const held: CardHostActionPreview = {
      action: "cancel",
      reason: "Water damage in the room",
      guestMessage: MESSAGE,
      cancellationKind: "property",
      payment: "card_refund",
      inventory: "release",
      currency: "IDR",
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" },
      total: { before: "1545000.00", after: "1545000.00" },
      terms: null,
      cardRefund: { paidMinor: "154500000", refundMinor: "154500000", currency: "IDR" },
      cancellationOutcome: null,
      expiresAt: "2026-12-09T09:50:00.000Z",
    };
    const asked: unknown[][] = [];
    const previewing = (
      preview: Partial<CardHostActionPreview> | null = {},
      booking: Partial<CardBooking> = {},
    ) =>
      reader({
        booking: async () => ({ ...(await reader().booking(P, BOOKING))!, ...booking }),
        hostActionPreview: async (...read) => {
          asked.push(read);
          return preview && { ...held, ...preview };
        },
      });
    const args = (cancellationKind = "property") => ({
      propertyId: P,
      guestBookingId: BOOKING,
      previewId: PREVIEW,
      cancellationKind,
      reason: "Water damage in the room",
      guestMessage: MESSAGE,
    });
    // C1: the hotel cancels a card stay; everything paid goes back.
    expect(await write("booking_cancel@1", args(), previewing())).toEqual({
      question: "Cancel Anna Keller's booking?",
      doneTitle: "Cancelled Anna Keller's booking",
      yesLabel: "Yes, cancel and refund IDR 1,545,000.00",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "Deluxe Double" },
        { label: "Asked by", value: "The hotel: no cancellation fee" },
        { label: "Paid", value: "IDR 1,545,000.00 by card online" },
        { label: "Refund", value: "IDR 1,545,000.00 back to the card" },
        { label: "Reason", value: "Water damage in the room" },
        { label: "Message", value: MESSAGE },
      ],
      effects: [
        "vayada asks Stripe to refund IDR 1,545,000.00 to Anna Keller's card right after your " +
          "Yes. Stripe keeps its processing fee.",
        "Anna Keller gets an email that the booking was cancelled, with the message above.",
        "The nights are free again.",
        "Only your team sees the reason; the guest never does.",
        "vayada can't undo a cancellation.",
      ],
    });
    expect(asked.at(-1)).toEqual([P, BOOKING, PREVIEW]);
    // C2: at the guest's request, the booked terms keep a fee.
    const atRequest = await write(
      "booking_cancel@1",
      args("guest_request"),
      previewing({
        cancellationKind: "guest_request",
        cardRefund: { paidMinor: "103000000", refundMinor: "51500000", currency: "IDR" },
        cancellationOutcome: {
          daysBeforeCheckIn: 3,
          totalMinor: "103000000",
          retainedMinor: "51500000",
        },
      }),
    );
    expect(atRequest).toMatchObject({
      question: "Cancel Anna Keller's booking at their request?",
      yesLabel: "Yes, cancel and refund IDR 515,000.00",
    });
    expect(atRequest.details.slice(2, 7)).toEqual([
      { label: "Asked by", value: "Anna Keller: the booked cancellation terms apply" },
      // The fake booking's rooms record no terms.
      { label: "Terms", value: "Not recorded on this booking" },
      { label: "Fee", value: "IDR 515,000.00 of IDR 1,030,000.00 (3 days before check-in)" },
      { label: "Paid", value: "IDR 1,030,000.00 by card online" },
      { label: "Refund", value: "IDR 515,000.00 back to the card" },
    ]);
    // The booked terms in the booking page's words (each date the last day it applies, counted
    // from check-in Sat 12 Dec), one line per room type when they differ.
    const termsRow = async (...terms: [string, CardBookedTerms | null][]) => {
      const fake = (await reader().booking(P, BOOKING))!;
      const card = await write(
        "booking_cancel@1",
        args("guest_request"),
        previewing(
          {
            cancellationKind: "guest_request",
            cancellationOutcome: {
              daysBeforeCheckIn: 3,
              totalMinor: "154500000",
              retainedMinor: "0",
            },
          },
          {
            rooms: terms.map(([roomTypeId, room], index) => ({
              ...fake.rooms[0]!,
              assignmentId: `line-${index}`,
              roomTypeId,
              terms: room,
            })),
          },
        ),
      );
      return card.details.find((row) => row.label === "Terms")?.value;
    };
    const partial: CardBookedTerms = {
      kind: "partial",
      tiers: [
        { days: 3, percent: 50 },
        { days: 8, percent: 100 },
        { days: 1, percent: 0 },
      ],
    };
    expect(await termsRow([DELUXE, partial], [DELUXE, partial])).toBe(
      "Free cancellation until Fri 4 Dec, then 50% back until Wed 9 Dec, then no refund",
    );
    expect(await termsRow([DELUXE, { kind: "free", days: 2 }])).toBe(
      "Free cancellation until Thu 10 Dec, then no refund",
    );
    expect(await termsRow([DELUXE, { kind: "partial", tiers: [{ days: 5, percent: 30 }] }])).toBe(
      "30% back until Mon 7 Dec, then no refund",
    );
    for (const none of [
      { kind: "non_refundable" },
      { kind: "partial", tiers: [{ days: 5, percent: 0 }] },
      { kind: "partial", tiers: [] },
    ] as const)
      expect(await termsRow([DELUXE, none]), JSON.stringify(none)).toBe("Non-refundable");
    expect(
      await termsRow(
        [DELUXE, { kind: "non_refundable" }],
        [SUITE, { kind: "free", days: 0 }],
        [SUITE, null],
      ),
    ).toBe(
      "Deluxe Double: Non-refundable\nGarden Suite: Free cancellation until Sat 12 Dec, then no " +
        "refund\nGarden Suite: Not recorded on this booking",
    );
    // The hotel's own cancel has no fee: no terms.
    expect(
      (await write("booking_cancel@1", args(), previewing())).details.map((row) => row.label),
    ).not.toContain("Terms");
    // The terms keep it all: nothing goes back.
    const keptAll = await write(
      "booking_cancel@1",
      args("guest_request"),
      previewing({
        cancellationKind: "guest_request",
        cardRefund: { paidMinor: "103000000", refundMinor: "0", currency: "IDR" },
        cancellationOutcome: {
          daysBeforeCheckIn: 1,
          totalMinor: "103000000",
          retainedMinor: "103000000",
        },
      }),
    );
    expect(keptAll.yesLabel).toBe("Yes, cancel it");
    expect(keptAll.details).toContainEqual({ label: "Refund", value: "Nothing" });
    expect(keptAll.effects[0]).toBe(
      "Nothing goes back to the card: the booked terms keep what was paid.",
    );
    // A card deposit below what the terms keep: the rest is recorded, never charged.
    const deposit = await write(
      "booking_cancel@1",
      args("guest_request"),
      previewing({
        cancellationKind: "guest_request",
        cardRefund: { paidMinor: "30000000", refundMinor: "0", currency: "IDR" },
        cancellationOutcome: {
          daysBeforeCheckIn: 1,
          totalMinor: "103000000",
          retainedMinor: "103000000",
        },
      }),
    );
    expect(deposit.effects.slice(0, 2)).toEqual([
      "Nothing goes back to the card: the booked terms keep what was paid.",
      "The rest of the fee, IDR 730,000.00, is recorded on the booking, not charged automatically.",
    ]);
    // Nothing more than what was paid: no such line.
    expect(atRequest.effects).toHaveLength(5);
    // C3: pay at the hotel, nothing paid; no message, no email address.
    const unpaid = await write(
      "booking_cancel@1",
      args(),
      previewing(
        { payment: "no_payment_received", cardRefund: null, guestMessage: null },
        { guestHasEmail: false },
      ),
    );
    expect(unpaid.yesLabel).toBe("Yes, cancel it");
    expect(unpaid.details.slice(3)).toEqual([
      { label: "Payment", value: "Nothing paid yet" },
      { label: "Reason", value: "Water damage in the room" },
      { label: "Message", value: "No message" },
    ]);
    expect(unpaid.effects.slice(0, 2)).toEqual([
      "Nothing is charged or refunded: no payment was received.",
      "No email goes to the guest: the booking has no email address.",
    ]);
    // At the guest's request, unpaid: the fee is recorded, never charged.
    expect(
      (
        await write(
          "booking_cancel@1",
          args("guest_request"),
          previewing({
            cancellationKind: "guest_request",
            payment: "no_payment_received",
            cardRefund: null,
            cancellationOutcome: {
              daysBeforeCheckIn: 3,
              totalMinor: "103000000",
              retainedMinor: "51500000",
            },
          }),
        )
      ).effects[0],
    ).toBe("Nothing is charged: the fee is recorded on the booking, not charged automatically.");
    // A guest without a name.
    expect(
      await write(
        "booking_cancel@1",
        args("guest_request"),
        previewing(
          {
            cancellationKind: "guest_request",
            cancellationOutcome: {
              daysBeforeCheckIn: 9,
              totalMinor: "154500000",
              retainedMinor: "0",
            },
          },
          { guestName: " " },
        ),
      ),
    ).toMatchObject({
      question: "Cancel booking VAY-1042 at the guest's request?",
      details: expect.arrayContaining([
        { label: "Asked by", value: "The guest: the booked cancellation terms apply" },
      ]),
    });
    // While it waits, the card closes once the booking moved on, or the preview is gone or isn't
    // what the AI asked for.
    for (const [read, kind, why] of [
      [previewing({}, { status: "canceled" }), "property", "cancelled meanwhile"],
      [previewing({}, { status: "checked_in" }), "property", "checked in meanwhile"],
      [previewing(null), "property", "expired or someone else's"],
      [previewing({ action: "reject" }), "property", "another action"],
      [previewing({}), "guest_request", "the hotel's cancel for a guest's request"],
      [
        previewing({
          cancellationKind: "guest_request",
          cancellationOutcome: { daysBeforeCheckIn: 3, totalMinor: "1", retainedMinor: "0" },
        }),
        "property",
        "a guest's request for the hotel's cancel",
      ],
      [previewing({ cancellationKind: "guest_request" }), "guest_request", "terms not read"],
      [previewing({ cardRefund: null }), "property", "a refund without its amount"],
      [previewing({ payment: "authorization_void" }), "property", "a payment the card can't name"],
      [
        reader({ booking: async () => null, hostActionPreview: async () => held }),
        "property",
        "no booking",
      ],
    ] as const) {
      await expect(write("booking_cancel@1", args(kind), read), why).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    await expect(write("booking_cancel@1", args(), reader())).rejects.toThrow(CardReadError);
    // Once answered, only the booking is read: the preview may be gone by then.
    expect(
      await write("booking_cancel@1", args(), previewing(null, { status: "canceled" }), false),
    ).toEqual({
      question: "Cancel Anna Keller's booking?",
      doneTitle: "Cancelled Anna Keller's booking",
      yesLabel: "Yes, cancel it",
      details: [{ label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" }],
      effects: [],
    });
  });

  it("moves a booking's stay: the card shows vayada's preview of the new dates (VAY-2560)", async () => {
    const PREVIEW = "a0a0a0a0-0000-4000-8000-0000000000d1";
    const MESSAGE = "Hi Anna Keller,\nas you asked, your stay is now Fri 19 to Mon 22 Feb.";
    const held: CardHostActionPreview = {
      action: "edit_dates",
      reason: "Guest asked by phone to come a week later.",
      guestMessage: MESSAGE,
      cancellationKind: null,
      payment: "no_payment_received",
      inventory: "replace",
      currency: "IDR",
      stay: { checkIn: "2027-02-19", checkOut: "2027-02-22" },
      total: { before: "1545000.00", after: "1620000.00" },
      terms: [{ roomName: null, type: "flexible", before: "2026-12-05", after: "2027-02-12" }],
      cardRefund: null,
      cancellationOutcome: null,
      expiresAt: "2026-12-09T09:50:00.000Z",
    };
    const asked: unknown[][] = [];
    const previewing = (
      preview: Partial<CardHostActionPreview> | null = {},
      booking: { status?: string; guestHasEmail?: boolean; guestName?: string } = {},
    ) =>
      reader({
        booking: async () => ({ ...(await reader().booking(P, BOOKING))!, ...booking }),
        hostActionPreview: async (...read) => {
          asked.push(read);
          return preview && { ...held, ...preview };
        },
      });
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      previewId: PREVIEW,
      checkIn: "2027-02-19",
      checkOut: "2027-02-22",
      reason: "Guest asked by phone to come a week later.",
      guestMessage: MESSAGE,
    };
    expect(await write("booking_dates_change@1", args, previewing())).toEqual({
      question: "Move Anna Keller's stay to Fri 19 – Mon 22 Feb 2027?",
      doneTitle: "Moved Anna Keller's stay to Fri 19 – Mon 22 Feb 2027",
      yesLabel: "Yes, change the dates",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Now", value: "3 nights, Sat 12 to Tue 15 Dec" },
        { label: "New", value: "3 nights, Fri 19 to Mon 22 Feb 2027" },
        { label: "Room", value: "Deluxe Double, booked again for the new dates" },
        { label: "Total", value: "IDR 1,545,000.00 → IDR 1,620,000.00" },
        { label: "Payment", value: "Pay at the hotel, nothing paid yet" },
        { label: "Terms", value: "Free cancellation until Sat 5 Dec → Fri 12 Feb 2027" },
        { label: "Reason", value: "Guest asked by phone to come a week later." },
        { label: "Message", value: MESSAGE },
      ],
      effects: [
        "Anna Keller gets an email with the new dates and the message above.",
        "The rooms are freed for the old nights and booked for the new ones. Room numbers are " +
          "cleared: assign them again.",
        "No payment is taken: Anna Keller pays IDR 1,620,000.00 at the hotel.",
        "Only your team sees the reason; the guest never does.",
        "vayada can't undo a date change. To go back, ask for another one.",
      ],
    });
    expect(asked.at(-1)).toEqual([P, BOOKING, PREVIEW]);
    // Terms per room type, a non-refundable rate, no message, no email address, no name.
    const other = await write(
      "booking_dates_change@1",
      args,
      previewing(
        {
          guestMessage: null,
          terms: [
            {
              roomName: "Deluxe Double",
              roomCount: 1,
              type: "non_refundable",
              before: null,
              after: null,
            },
            {
              roomName: "Garden Suite",
              roomCount: 2,
              type: "flexible",
              before: "2026-12-05",
              after: "2027-02-12",
            },
          ],
        },
        { guestHasEmail: false, guestName: " " },
      ),
    );
    expect(other.question).toBe("Move the stay of booking VAY-1042 to Fri 19 – Mon 22 Feb 2027?");
    expect(other.details).toContainEqual({
      label: "Terms",
      value:
        "1 × Deluxe Double: Non-refundable\n2 × Garden Suite: Free cancellation until Sat 5 Dec → " +
        "Fri 12 Feb 2027",
    });
    expect(other.details).toContainEqual({ label: "Message", value: "No message" });
    expect(other.effects.slice(0, 3)).toEqual([
      "No email goes to the guest: the booking has no email address.",
      expect.any(String),
      "No payment is taken: the guest pays IDR 1,620,000.00 at the hotel.",
    ]);
    // New dates inside the free-cancellation window: the new last free day is already behind the
    // hotel's today (at 20:00 UTC on Wed 9 Dec, Makassar is on Thu 10 Dec already).
    const late = (timezone: string | null) =>
      write(
        "booking_dates_change@1",
        { ...args, checkIn: "2026-12-12", checkOut: "2026-12-15" },
        previewing({
          stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" },
          terms: [
            {
              roomName: null,
              type: "flexible",
              before: "2026-12-05",
              after: "2026-12-09",
            },
          ],
          timezone,
        }),
        true,
        new Date("2026-12-09T20:00:00Z"),
      );
    expect((await late("Asia/Makassar")).details).toContainEqual({
      label: "Terms",
      value: "Free cancellation until Sat 5 Dec → already past (Wed 9 Dec)",
    });
    expect((await late(null)).details).toContainEqual({
      label: "Terms",
      value: "Free cancellation until Sat 5 Dec → Wed 9 Dec",
    });
    // No terms in the preview: no Terms row.
    expect(
      (await write("booking_dates_change@1", args, previewing({ terms: null }))).details.map(
        (row) => row.label,
      ),
    ).not.toContain("Terms");
    // While it waits, the card closes once the booking moved on, or the preview is gone or is
    // not these dates.
    for (const [read, why] of [
      [previewing({}, { status: "canceled" }), "cancelled meanwhile"],
      [previewing(null), "expired or someone else's"],
      [previewing({ action: "cancel" }), "another action"],
      [previewing({ stay: { checkIn: "2027-02-20", checkOut: "2027-02-22" } }), "other dates"],
      [previewing({ inventory: "release" }), "rooms not booked again"],
      [previewing({ payment: "card_refund" }), "a payment"],
      [reader({ booking: async () => null, hostActionPreview: async () => held }), "no booking"],
    ] as const) {
      await expect(write("booking_dates_change@1", args, read), why).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    await expect(
      write("booking_dates_change@1", { ...args, checkOut: "2027-02-19" }, previewing()),
    ).rejects.toThrow(CardTargetMissingError);
    // Such dates are refused when the AI asks, never shown.
    for (const checkOut of ["2027-02-19", "2027-02-18"])
      expect(changeArgumentProblem("booking_dates_change@1", { ...args, checkOut })).toBe(
        "checkOut: must be after checkIn",
      );
    expect(changeArgumentProblem("booking_dates_change@1", args)).toBeNull();
    await expect(write("booking_dates_change@1", args, reader())).rejects.toThrow(CardReadError);
    // Once answered, only the booking is read.
    expect(
      await write("booking_dates_change@1", args, previewing(null, { status: "canceled" }), false),
    ).toEqual({
      question: "Move Anna Keller's stay to Fri 19 – Mon 22 Feb 2027?",
      doneTitle: "Moved Anna Keller's stay to Fri 19 – Mon 22 Feb 2027",
      yesLabel: "Yes, change the dates",
      details: [{ label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" }],
      effects: [],
    });
  });

  it("publishes the booking page only as vayada checked it, and says whether it is live yet (VAY-2532 F)", async () => {
    const MANIFEST = `sha256:${"a".repeat(64)}`;
    const READINESS = `sha256:${"b".repeat(64)}`;
    const LIVE = "f0f0f0f0-0000-4000-8000-000000000001";
    const page: CardPublication = {
      propertyName: "TEST ONLY Agent",
      activeContentRevisionId: null,
      liveSince: null,
      inProgress: false,
      readiness: {
        ready: true,
        evaluatedAt: "2026-12-09T14:02:00.000Z",
        sourceManifestHash: MANIFEST,
        readinessHash: READINESS,
      },
    };
    const reads: unknown[][] = [];
    const publishing = (
      changes: Partial<CardPublication> = {},
      ran: CardPublicationOperation | null = null,
    ) =>
      reader({
        bookingPublication: async (...read) => {
          reads.push(read);
          return { ...page, ...changes };
        },
        publicationOperation: async (...read) => {
          reads.push(read);
          return ran;
        },
      });
    const args = {
      propertyId: P,
      expectedActiveContentRevisionId: null,
      expectedSourceManifestHash: MANIFEST,
      expectedReadinessHash: READINESS,
    };
    // A first publish.
    expect(await write("booking_page_publish@1", args, publishing())).toEqual({
      question: "Publish the booking page of TEST ONLY Agent?",
      // Never "published" before the publication says so.
      doneTitle: "Asked vayada to publish the booking page of TEST ONLY Agent",
      yesLabel: "Yes, publish it",
      details: [
        { label: "Hotel", value: "TEST ONLY Agent" },
        // No time: the checks run on every read, and the card must read the same at the Yes.
        { label: "Checks", value: "Ready: every setup check passed" },
        { label: "Live now", value: "Not published yet" },
      ],
      effects: [
        "The booking page goes online within a minute: guests can find it and book.",
        "vayada can't undo a publish.",
      ],
    });
    expect(reads).toEqual([[P]]);
    // The checks run again on every read: the card reads the same, so a Yes minutes later holds.
    expect(
      await write(
        "booking_page_publish@1",
        args,
        publishing({ readiness: { ...page.readiness, evaluatedAt: "2026-12-09T14:09:30.000Z" } }),
      ),
    ).toEqual(await write("booking_page_publish@1", args, publishing()));
    // A page live now: its version is replaced; when it went live, when vayada knows.
    const live = { ...args, expectedActiveContentRevisionId: LIVE };
    const replaced = await write(
      "booking_page_publish@1",
      live,
      publishing({ activeContentRevisionId: LIVE, liveSince: "2026-12-07T10:40:00.000Z" }),
    );
    expect(replaced.details.at(-1)).toEqual({
      label: "Live now",
      value: "Published Mon 7 Dec, 10:40 UTC",
    });
    expect(replaced.effects).toEqual([
      "Guests see the new version within a minute and can book from it.",
      "The version live now is replaced.",
      "vayada can't undo a publish. To change it again, edit the setup and publish again.",
    ]);
    expect(
      (
        await write("booking_page_publish@1", live, publishing({ activeContentRevisionId: LIVE }))
      ).details.at(-1),
    ).toEqual({ label: "Live now", value: "Published" });
    expect(
      (await write("booking_page_publish@1", args, publishing({ propertyName: null }))).question,
    ).toBe("Publish the booking page of this hotel?");
    // While it waits, the card closes once the setup or the live version isn't what vayada
    // checked (the Publish would refuse it), or a publication is running.
    for (const [changes, why] of [
      [{ inProgress: true }, "publishing now"],
      [{ readiness: { ...page.readiness, ready: false } }, "no longer ready"],
      [
        { readiness: { ...page.readiness, sourceManifestHash: `sha256:${"c".repeat(64)}` } },
        "setup edited",
      ],
      [
        { readiness: { ...page.readiness, readinessHash: `sha256:${"d".repeat(64)}` } },
        "checks changed",
      ],
      [{ activeContentRevisionId: LIVE }, "published by someone meanwhile"],
    ] as const) {
      await expect(write("booking_page_publish@1", args, publishing(changes)), why).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    await expect(write("booking_page_publish@1", args, reader())).rejects.toThrow(CardReadError);
    // Afterwards: the publication this Yes started, never "published" before it is live.
    const answered = (
      ran: CardPublicationOperation | null,
      result: unknown = { operationId: "op-1" },
    ) =>
      writeChangeCard("booking_page_publish@1", {
        propertyId: P,
        arguments: args,
        reader: publishing({ activeContentRevisionId: LIVE }, ran),
        now: NOW,
        waiting: false,
        result,
      });
    const hotel = { label: "Hotel", value: "TEST ONLY Agent" };
    expect(
      await answered({ status: "pending", completedAt: null, failureCode: null }),
    ).toMatchObject({
      doneTitle: "Publishing the booking page of TEST ONLY Agent",
      details: [hotel, { label: "Status", value: "Publishing: live within a minute" }],
      // Still finishing: whoever shows the card reads it again.
      settling: true,
    });
    expect(reads.at(-1)).toEqual([P, "op-1"]);
    // The publisher can't confirm it: never "published", and not "publishing" either.
    const unconfirmed = await answered({ status: "unknown", completedAt: null, failureCode: null });
    expect(unconfirmed).toMatchObject({
      doneTitle: "Asked vayada to publish the booking page of TEST ONLY Agent",
      details: [
        hotel,
        {
          label: "Status",
          value: "vayada can't confirm yet whether it is live. Check it in vayada.",
        },
      ],
    });
    expect(unconfirmed).not.toHaveProperty("settling");
    expect(
      await answered({
        status: "succeeded",
        completedAt: "2026-12-09T14:03:00.000Z",
        failureCode: null,
      }),
    ).toMatchObject({
      doneTitle: "Published the booking page of TEST ONLY Agent",
      details: [hotel, { label: "Live", value: "Since Wed 9 Dec, 14:03 UTC" }],
    });
    expect(
      await answered({
        status: "failed",
        completedAt: null,
        failureCode: "source_content_changed",
      }),
    ).toMatchObject({
      doneTitle: "The booking page of TEST ONLY Agent wasn't published",
      details: [hotel, { label: "Why", value: "The setup changed while it was being published." }],
      effects: ["Nothing changed for guests. Publish it again in vayada."],
    });
    // Can't tell (not read, or nothing kept from the run): only what vayada did, never "published".
    for (const [ran, result] of [
      [null, { operationId: "op-1" }],
      [{ status: "succeeded", completedAt: null, failureCode: null }, null],
    ] as const)
      expect(await answered(ran, result)).toMatchObject({
        doneTitle: "Asked vayada to publish the booking page of TEST ONLY Agent",
        details: [hotel],
      });
  });

  it("shows a review response draft saved without a Yes, and its Undo (VAY-2527)", async () => {
    const args = {
      propertyId: P,
      reviewId: "dddddddd-0000-4000-8000-0000000000e1",
      text: "  Thank you for staying with us; breakfast now runs until 11.  ",
    };
    expect(await write("review_reply_draft_save@1", args)).toEqual({
      question: "Save a response draft for the review by Anna Keller?",
      doneTitle: "Saved a response draft for the review by Anna Keller",
      yesLabel: "Yes, save the draft",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Booking.com" },
        { label: "Rating", value: "9.0" },
        { label: "Draft", value: "Thank you for staying with us; breakfast now runs until 11." },
      ],
      effects: [
        "Nothing is published: a person reads it in Reviews and presses Submit response.",
        "The guest is not told.",
      ],
    });
    expect(
      await write("review_reply_draft_discard@1", {
        propertyId: P,
        reviewId: "dddddddd-0000-4000-8000-0000000000e1",
        draftId: "cdcdcdcd-0000-4000-8000-0000000000d1",
      }),
    ).toMatchObject({
      doneTitle: "Discarded the response draft for the review by Anna Keller",
      effects: ["Nothing had been published.", "The guest is not told."],
    });
    await expect(
      write("review_reply_draft_save@1", { ...args, reviewId: "gone" }),
    ).rejects.toBeInstanceOf(CardTargetMissingError);
  });

  it("asks to publish a review response, word for word, saying anyone can read it (VAY-2532)", async () => {
    const REVIEW_ID = "dddddddd-0000-4000-8000-0000000000e1";
    const args = {
      propertyId: P,
      reviewId: REVIEW_ID,
      text: "  Thank you for staying with us; breakfast now runs until 11.  ",
    };
    const withReview = (review: Partial<CardReview>) => ({
      ...reader(),
      async review() {
        return {
          guestName: "Anna Keller",
          channel: "booking.com",
          rating: "9.0",
          reviewedAt: "2026-12-05T08:00:00.000Z",
          body: "Lovely room, but breakfast ended too early.",
          answered: false,
          ...review,
        };
      },
    });
    expect(await write("review_reply_publish@1", args, withReview({}))).toEqual({
      question: "Publish this response to the review by Anna Keller?",
      doneTitle: "Published a response to the review by Anna Keller",
      yesLabel: "Yes, publish it",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Booking.com" },
        { label: "Rating", value: "9.0" },
        { label: "Review", value: "Lovely room, but breakfast ended too early." },
        {
          label: "Response",
          value: "Thank you for staying with us; breakfast now runs until 11.",
        },
      ],
      effects: [
        "Anyone can read it on Booking.com, under the review.",
        "vayada can't change or take it back once it is published.",
      ],
    });
    // A long review shows its first 300 characters; a review without text shows none.
    const long = `${"Great stay. ".repeat(40)}`;
    const shown = (await write("review_reply_publish@1", args, withReview({ body: long }))).details;
    const review = shown.find((detail) => detail.label === "Review")!.value;
    expect(review.endsWith(" …")).toBe(true);
    expect(review.length).toBeLessThanOrEqual(302);
    expect(long.startsWith(review.slice(0, -2))).toBe(true);
    expect(
      (await write("review_reply_publish@1", args, withReview({ body: "  " }))).details.map(
        (detail) => detail.label,
      ),
    ).toEqual(["Guest", "Channel", "Rating", "Response"]);
    // An unknown channel is named in general words.
    expect(
      (await write("review_reply_publish@1", args, withReview({ channel: "somewhere" })))
        .effects[0],
    ).toBe("Anyone can read it on the channel, under the review.");
    // A review answered since the AI asked: the card waits for nothing. Once done, it still shows.
    await expect(
      write("review_reply_publish@1", args, withReview({ answered: true })),
    ).rejects.toBeInstanceOf(CardTargetMissingError);
    await expect(
      write("review_reply_publish@1", args, withReview({ answered: true }), false),
    ).resolves.toMatchObject({ doneTitle: "Published a response to the review by Anna Keller" });
  });

  it("sorts a guest conversation, telling that the guest is not told", async () => {
    const args = { propertyId: P, threadId: THREAD, expectedThreadVersion: 4 };
    expect(await write("thread_mark_done@1", args)).toEqual({
      question: "Mark the conversation with Anna Keller as done?",
      doneTitle: "Marked the conversation with Anna Keller as done",
      yesLabel: "Yes, mark it done",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Airbnb" },
        { label: "Last message", value: "Wed 9 Dec, 08:00 UTC" },
      ],
      effects: [
        "It leaves the list of conversations that need an answer.",
        "The guest is not told.",
      ],
    });
    expect(
      await write("thread_follow_up@1", { ...args, followUpAt: "2026-12-14T09:00:00.000Z" }),
    ).toMatchObject({
      question: "Set the conversation with Anna Keller aside until Mon 14 Dec, 09:00 UTC?",
      details: [
        { label: "Guest", value: "Anna Keller" },
        { label: "Channel", value: "Airbnb" },
        { label: "Last message", value: "Wed 9 Dec, 08:00 UTC" },
        { label: "Until", value: "Mon 14 Dec, 09:00 UTC" },
      ],
    });
    const unnamed = reader({
      thread: async () => ({
        version: 4,
        guestName: null,
        channel: "email",
        providerChannel: null,
        lastMessageAt: null,
      }),
    });
    expect(await write("thread_reopen@1", args, unnamed)).toMatchObject({
      question: "Open a guest conversation again?",
      details: [
        { label: "Guest", value: "Name not known" },
        { label: "Channel", value: "Email" },
      ],
    });
    await expect(
      write("thread_mark_done@1", args, reader({ thread: async () => null })),
    ).rejects.toThrow(CardTargetMissingError);
  });

  it("refuses a change whose record moved past the version vayada read when the AI asked", async () => {
    // Each change keeps the version read when the AI asked (proposeChange); while it waits, a
    // record a person changed since is no longer the one asked about. After the answer the card
    // still reads, since the change itself moves the record on.
    const cases = [
      [
        "room_block_release@1",
        { propertyId: P, blockId: BLOCK, expectedVersion: "3" },
        reader({
          roomBlock: async () => ({ ...(await reader().roomBlock(P, BLOCK))!, version: "4" }),
        }),
      ],
      [
        "room_status_set@1",
        {
          propertyId: P,
          roomTypeId: DELUXE,
          roomUnitId: R14,
          expectedRevision: 7,
          changes: { status: "available" },
        },
        reader({
          rooms: async () =>
            (await reader().rooms(P)).map((room) => ({ ...room, roomUnitsRevision: 8 })),
        }),
      ],
      [
        "room_status_set@1",
        {
          propertyId: P,
          roomTypeId: DELUXE,
          roomUnitId: R14,
          expectedRevision: 7,
          changes: { status: "available" },
        },
        // A rooms list without the revision: nothing to compare, never a Yes on a guess.
        reader({
          rooms: async () =>
            (await reader().rooms(P)).map((room) => ({ ...room, roomUnitsRevision: null })),
        }),
      ],
      [
        "thread_mark_done@1",
        { propertyId: P, threadId: THREAD, expectedThreadVersion: 4 },
        reader({ thread: async () => ({ ...(await reader().thread(P, THREAD))!, version: 5 }) }),
      ],
      [
        "booking_room_move@1",
        {
          propertyId: P,
          guestBookingId: BOOKING,
          assignmentId: LINE,
          roomId: R14,
          expectedVersion: LINE_VERSION,
        },
        bookingRooms((room) => ({ ...room, version: "2026-12-08T10:05:00.000Z" })),
      ],
    ] as const;
    for (const [action, args, moved] of cases) {
      expect(await write(action, args), action).toMatchObject({ question: expect.any(String) });
      await expect(write(action, args, moved), action).rejects.toThrow(CardTargetMissingError);
      expect(await write(action, args, moved, false), action).toMatchObject({
        doneTitle: expect.any(String),
      });
    }
  });

  it("asks to mark a booking paid, for the balance it read (VAY-2532)", async () => {
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      settlementMethod: "cash",
      expectedBalanceAmount: "1545000.00",
      expectedCurrency: "IDR",
    };
    const withPayment = (
      payment: Partial<CardBookingPayment>,
      guestName = "Anna Keller",
      status = "confirmed",
    ) =>
      reader({
        booking: async () => ({
          ...(await reader().booking(P, BOOKING))!,
          guestName,
          status,
          payment: {
            total: { amountDecimal: "1545000.00", currency: "IDR" },
            balance: { amountDecimal: "1545000.00", currency: "IDR" },
            method: "pay_at_property",
            status: "unpaid",
            amountUnverified: false,
            awaitingConfirmation: false,
            ...payment,
          },
        }),
      });
    expect(await write("booking_mark_paid@1", args, withPayment({}))).toEqual({
      question: "Mark Anna Keller's booking as paid?",
      doneTitle: "Marked Anna Keller's booking as paid",
      yesLabel: "Yes, mark it paid",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Total", value: "IDR 1,545,000.00" },
        { label: "Paid by", value: "Cash" },
      ],
      effects: ["No money moves: vayada only records the payment.", "No email goes to the guest."],
    });
    // A bank transfer or PayPal booking's guest gets the final confirmation; a card deposit's
    // remainder shows what is left of the total.
    expect(
      await write(
        "booking_mark_paid@1",
        { ...args, settlementMethod: "bank_transfer" },
        withPayment({ method: "bank_transfer" }),
      ),
    ).toMatchObject({
      details: [expect.anything(), expect.anything(), { label: "Paid by", value: "Bank transfer" }],
      effects: [
        expect.anything(),
        "Anna Keller gets the final confirmation email.",
        "Only the account owner can confirm this payment.",
      ],
    });
    // Cash the desk took on a confirmed bank transfer booking is the desk's to record.
    expect(
      (await write("booking_mark_paid@1", args, withPayment({ method: "bank_transfer" }))).effects,
    ).toEqual([
      "No money moves: vayada only records the payment.",
      "Anna Keller gets the final confirmation email.",
    ]);
    // Without a method the booking's own is recorded, as the PMS's booking page does: a PayPal
    // payment waiting is the owner's to confirm.
    const ownMethod = {
      propertyId: P,
      guestBookingId: BOOKING,
      expectedBalanceAmount: "1545000.00",
      expectedCurrency: "IDR",
    };
    expect(
      await write(
        "booking_mark_paid@1",
        ownMethod,
        withPayment({ method: "paypal" }, "Anna Keller", "pending_payment"),
      ),
    ).toMatchObject({
      details: [expect.anything(), expect.anything(), { label: "Paid by", value: "PayPal" }],
      effects: [
        expect.anything(),
        "Anna Keller gets the final confirmation email.",
        "Only the account owner can confirm this payment.",
      ],
    });
    expect(await write("booking_mark_paid@1", ownMethod, withPayment({}))).toMatchObject({
      details: [expect.anything(), expect.anything(), { label: "Paid by", value: "At the hotel" }],
    });
    expect(
      await write(
        "booking_mark_paid@1",
        { ...args, settlementMethod: "manual_card" },
        withPayment(
          {
            method: "card",
            status: "partially_paid",
            total: { amountDecimal: "3090000.00", currency: "IDR" },
          },
          " ",
        ),
      ),
    ).toMatchObject({
      question: "Mark booking VAY-1042 as paid?",
      details: [
        expect.anything(),
        { label: "Left to pay", value: "IDR 1,545,000.00 of IDR 3,090,000.00" },
        { label: "Paid by", value: "Card at the desk" },
      ],
      effects: [expect.anything(), "No email goes to the guest."],
    });
    // While it waits, a balance that changed or was paid closes the card as changed; a card
    // already answered still shows what was recorded.
    const paid = withPayment({
      status: "paid",
      balance: { amountDecimal: "0.00", currency: "IDR" },
    });
    for (const read of [
      reader({ booking: async () => null }),
      reader(),
      paid,
      withPayment({ balance: { amountDecimal: "1500000.00", currency: "IDR" } }),
      withPayment({ balance: { amountDecimal: "1545000.00", currency: "EUR" } }),
      // The route would record nothing: made in the PMS, cancelled, or an unverified amount.
      withPayment({ method: null }),
      withPayment({}, "Anna Keller", "cancelled"),
      withPayment({ amountUnverified: true }),
    ])
      await expect(write("booking_mark_paid@1", args, read)).rejects.toBeInstanceOf(
        CardTargetMissingError,
      );
    expect(await write("booking_mark_paid@1", args, paid, false)).toMatchObject({
      doneTitle: "Marked Anna Keller's booking as paid",
      details: [
        expect.anything(),
        { label: "Total", value: "IDR 1,545,000.00" },
        expect.anything(),
      ],
    });
    await expect(
      write("booking_mark_paid@1", { ...args, settlementMethod: "voucher" }, withPayment({})),
    ).rejects.toBeInstanceOf(CardTargetMissingError);
  });

  it("asks to accept a booking request, for the amount it charges (VAY-2532 D1)", async () => {
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      expectedAmount: "1545000.00",
      expectedCurrency: "IDR",
    };
    const IDR = (amountDecimal: string) => ({ amountDecimal, currency: "IDR" });
    const request = (
      payment: Partial<CardBookingPayment>,
      guestName = "Test Guest",
      status = "pending_payment",
    ) =>
      reader({
        booking: async () => ({
          ...(await reader().booking(P, BOOKING))!,
          guestName,
          status,
          roomName: "Deluxe Double",
          payment: {
            total: IDR("1545000.00"),
            balance: IDR("1545000.00"),
            method: "card",
            status: "authorized",
            amountUnverified: false,
            awaitingConfirmation: false,
            deadline: "2026-12-10T09:40:00.000Z",
            cardHold: IDR("1545000.00"),
            ...payment,
          },
        }),
      });
    // As on the design page: the amount on the Yes, the charge through Stripe, the email.
    expect(await write("booking_request_accept@1", args, request({}))).toEqual({
      question: "Accept Test Guest's booking request?",
      doneTitle: "Accepted Test Guest's booking request",
      yesLabel: "Yes, accept and charge IDR 1,545,000",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "Deluxe Double" },
        { label: "Total", value: "IDR 1,545,000" },
        { label: "Payment", value: "Card, held when Test Guest asked" },
      ],
      effects: [
        "vayada charges IDR 1,545,000 to Test Guest's card through Stripe: the amount held when they asked.",
        "Test Guest gets an email that the booking is confirmed.",
      ],
    });
    // A deposit request (VAY-2205): only the deposit is charged; cents are never rounded.
    const deposit = { ...args, expectedAmount: "463500.50" };
    expect(
      await write(
        "booking_request_accept@1",
        deposit,
        request({ cardHold: IDR("463500.50") }),
      ),
    ).toMatchObject({
      yesLabel: "Yes, accept and charge IDR 463,500.50",
      effects: [
        "vayada charges IDR 463,500.50 to Test Guest's card through Stripe: the amount held when they asked.",
        "The rest, IDR 1,081,499.50, is left to pay.",
        "Test Guest gets an email that the booking is confirmed.",
      ],
    });
    // Pay at the hotel and bank transfer: nothing is charged now.
    const unpaid = { status: "unpaid", cardHold: null };
    expect(
      await write(
        "booking_request_accept@1",
        args,
        request({ ...unpaid, method: "pay_at_property" }),
      ),
    ).toMatchObject({
      yesLabel: "Yes, accept it",
      details: [expect.anything(), expect.anything(), expect.anything(), { label: "Payment", value: "At the hotel" }],
      effects: [
        "Nothing is charged now: Test Guest pays at the hotel.",
        "Test Guest gets an email that the booking is confirmed.",
      ],
    });
    expect(
      await write(
        "booking_request_accept@1",
        args,
        request({ ...unpaid, method: "bank_transfer" }),
      ),
    ).toMatchObject({
      yesLabel: "Yes, accept it",
      effects: ["Test Guest gets your bank details and has 24 hours to pay."],
    });
    // Without a guest name the card names the booking.
    expect(await write("booking_request_accept@1", args, request({}, " "))).toMatchObject({
      question: "Accept the request for booking VAY-1042?",
      effects: [
        "vayada charges IDR 1,545,000 to the guest's card through Stripe: the amount held when they asked.",
        "The guest gets an email that the booking is confirmed.",
      ],
    });
    // While it waits, it closes as changed once the request was answered or expired, its
    // deadline passed, or the amount it charges changed.
    for (const read of [
      reader({ booking: async () => null }),
      request({}, "Test Guest", "confirmed"),
      request({ deadline: "2026-12-09T09:39:00.000Z" }),
      request({ deadline: null }),
      request({ status: "unpaid", cardHold: null }),
      request({ cardHold: IDR("1500000.00") }),
      request({ cardHold: { amountDecimal: "1545000.00", currency: "EUR" } }),
      request({ amountUnverified: true }),
      request({ method: "paypal", status: "unpaid", cardHold: null }),
      request({ awaitingConfirmation: true }),
    ])
      await expect(write("booking_request_accept@1", args, read)).rejects.toBeInstanceOf(
        CardTargetMissingError,
      );
    // Answered: the card still shows what was accepted.
    expect(
      await write("booking_request_accept@1", args, request({}, "Test Guest", "confirmed"), false),
    ).toMatchObject({ doneTitle: "Accepted Test Guest's booking request" });
  });

  it("asks to send the booking confirmation again, to the address on the booking (VAY-2532)", async () => {
    const args = { propertyId: P, guestBookingId: BOOKING };
    const withEmail = (
      guestEmail: string | null,
      guestName = "Anna Keller",
      guestEmailHidden = false,
      status = "confirmed",
    ) =>
      reader({
        booking: async () => ({
          guestName,
          guestEmail,
          guestEmailHidden,
          reference: "VAY-1042",
          status,
          checkIn: "2026-12-12",
          checkOut: "2026-12-15",
          rooms: [],
          addOns: [],
        }),
      });
    expect(
      await write("booking_confirmation_email_send@1", args, withEmail(" anna@example.test ")),
    ).toEqual({
      question: "Send Anna Keller the booking confirmation again?",
      doneTitle: "Sent Anna Keller the booking confirmation again",
      yesLabel: "Yes, send it",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "To", value: "anna@example.test" },
        { label: "Email", value: "The booking confirmation vayada sends. Nothing is added to it." },
      ],
      effects: [
        "It goes only to the email address on the booking.",
        "Nothing on the booking changes.",
      ],
    });
    // A person who may not read guest contacts sees no address; a booking without a name is named
    // by its booking number.
    expect(
      await write("booking_confirmation_email_send@1", args, withEmail(null, " ", true)),
    ).toMatchObject({
      question: "Send the guest of booking VAY-1042 the booking confirmation again?",
      details: [
        expect.anything(),
        { label: "To", value: "The email address on the booking" },
        expect.anything(),
      ],
    });
    // A no-show is the route's to decide, so the card still asks.
    await expect(
      write(
        "booking_confirmation_email_send@1",
        args,
        withEmail("a@b.test", "Anna", false, "no_show"),
      ),
    ).resolves.toMatchObject({ yesLabel: "Yes, send it" });
    // While it waits, a booking the route won't send for, or one the person can see has no
    // address, closes the card as changed; a card already answered still shows.
    for (const read of [
      reader({ booking: async () => null }),
      withEmail("a@b.test", "Anna", false, "cancelled"),
      withEmail("a@b.test", "Anna", false, "pending"),
      withEmail(null),
      withEmail("  "),
    ])
      await expect(write("booking_confirmation_email_send@1", args, read)).rejects.toBeInstanceOf(
        CardTargetMissingError,
      );
    expect(
      await write(
        "booking_confirmation_email_send@1",
        args,
        withEmail("a@b.test", "Anna", false, "cancelled"),
        false,
      ),
    ).toMatchObject({ doneTitle: "Sent Anna the booking confirmation again" });
    expect(
      await write("booking_confirmation_email_send@1", args, withEmail(null), false),
    ).toMatchObject({
      details: [
        expect.anything(),
        { label: "To", value: "The email address on the booking" },
        expect.anything(),
      ],
    });
  });

  it("adds a private note, showing the note itself", async () => {
    const args = { propertyId: P, guestBookingId: BOOKING, body: "  Late arrival, keep room 12. " };
    expect(await write("booking_note_add@1", args)).toEqual({
      question: "Add a private note to Anna Keller's booking?",
      doneTitle: "Added a private note to Anna Keller's booking",
      yesLabel: "Yes, add the note",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Note", value: "Late arrival, keep room 12." },
      ],
      effects: ["Only your team sees the note; the guest never does."],
    });
    const sameDay = reader({
      booking: async () => ({
        guestName: "",
        reference: "VAY-1043",
        status: "confirmed",
        checkIn: "2026-12-12",
        checkOut: "2026-12-12",
        rooms: [],
        addOns: [],
      }),
    });
    expect(await write("booking_note_add@1", args, sameDay)).toMatchObject({
      question: "Add a private note to booking VAY-1043?",
      details: [{ label: "Booking", value: "VAY-1043 · from Sat 12 Dec" }, expect.anything()],
    });
  });

  it("deletes an added note (Undo), only if nobody edited it", async () => {
    const args = { propertyId: P, guestBookingId: BOOKING, noteId: R12, expectedEditedAt: null };
    expect(await write("booking_note_delete@1", args)).toEqual({
      question: "Delete the private note on Anna Keller's booking?",
      doneTitle: "Deleted the private note on Anna Keller's booking",
      yesLabel: "Yes, delete the note",
      details: [{ label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" }],
      effects: ["Only if nobody edited the note since."],
    });
  });

  it("moves a booking's room within its room type, saying what stays the same", async () => {
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      assignmentId: LINE,
      roomId: R14,
      expectedVersion: LINE_VERSION,
    };
    expect(await write("booking_room_move@1", args)).toEqual({
      question: "Move Anna Keller's booking from room 12 to room 14?",
      doneTitle: "Moved Anna Keller's booking from room 12 to room 14",
      yesLabel: "Yes, move to room 14",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room type", value: "Deluxe Double" },
        { label: "Now", value: "Room 12" },
        { label: "New", value: "Room 14" },
      ],
      effects: [
        "Room 12 is free for these nights again.",
        "The price and the rate plan stay the same.",
        "The guest is not told.",
      ],
    });
    // A room of the booking that has none yet gets one; ids in any letter case.
    expect(
      await write("booking_room_move@1", {
        ...args,
        assignmentId: LINE2.toUpperCase(),
        roomId: R12,
      }),
    ).toEqual({
      question: "Put Anna Keller's booking in room 12?",
      doneTitle: "Put Anna Keller's booking in room 12",
      yesLabel: "Yes, put it in room 12",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room type", value: "Deluxe Double" },
        { label: "Now", value: "No room yet" },
        { label: "New", value: "Room 12" },
      ],
      effects: ["The price and the rate plan stay the same.", "The guest is not told."],
    });
    // A room with nights of its own shows those.
    const ownNights = bookingRooms((room) => ({
      ...room,
      stay: { checkIn: "2026-12-13", checkOut: "2026-12-14" },
    }));
    expect((await write("booking_room_move@1", args, ownNights)).details[0]).toEqual({
      label: "Booking",
      value: "VAY-1042 · 1 night from Sun 13 Dec",
    });
    // Rooms that share a room type's rooms see it too.
    const linked = reader({ linkedRoomTypeIds: async () => [SUITE] });
    expect((await write("booking_room_move@1", args, linked)).effects.slice(-2)).toEqual([
      "Linked room types share these rooms, so their availability changes too: Garden Suite.",
      "If channels are connected, they get the new availability.",
    ]);

    // Never a room of another room type, the room it has, a guest already in the house, a room
    // line that ended, one that is gone, one whose room can't be named, or a booking that ended
    // without touching its rooms (an unpaid hold that expired).
    const suiteRoom = "ffffffff-0000-4000-8000-000000000020";
    const withSuite = reader({
      rooms: async () => [
        ...(await reader().rooms(P)),
        {
          roomId: suiteRoom,
          roomTypeId: SUITE,
          roomNumber: "20",
          status: "available",
          roomUnitsRevision: 2,
        },
      ],
    });
    const checkedOut = bookingRooms((room) => ({ ...room, status: "checked_out" }));
    const inHouse = bookingRooms((room) => ({ ...room, status: "in_house" }));
    const unnamed = bookingRooms((room) => ({ ...room, roomNumber: null }));
    const expired = reader({
      booking: async () => ({ ...(await reader().booking(P, BOOKING))!, status: "expired" }),
    });
    const refused = [
      [{ ...args, roomId: suiteRoom }, withSuite],
      [{ ...args, roomId: R12 }, reader()],
      [args, inHouse],
      [args, checkedOut],
      [args, expired],
      [{ ...args, assignmentId: "afafafaf-0000-4000-8000-000000000099" }, reader()],
      [args, unnamed],
    ] as const;
    for (const [changed, read] of refused) {
      await expect(write("booking_room_move@1", changed, read)).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // After the answer the line may be in the new room already: no old room is named then.
    const moved = bookingRooms((room) => ({ ...room, roomId: R14, roomNumber: "14" }));
    expect(await write("booking_room_move@1", args, moved, false)).toEqual({
      question: "Move Anna Keller's booking to room 14?",
      doneTitle: "Moved Anna Keller's booking to room 14",
      yesLabel: "Yes, move to room 14",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "14 · Deluxe Double" },
      ],
      effects: ["The price and the rate plan stay the same.", "The guest is not told."],
    });
  });

  /** The test booking with one room (LINE, changed) and the other cancelled. */
  const oneRoom = (change: (room: CardBookingRoom) => CardBookingRoom = (room) => room) =>
    bookingRooms((room) =>
      room.assignmentId === LINE ? change(room) : { ...room, status: "canceled" },
    );

  it("checks a guest in, saying the checklist is not ticked", async () => {
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      assignmentId: LINE,
      expectedVersion: LINE_VERSION,
    };
    expect(await write("booking_check_in@1", args, oneRoom())).toEqual({
      question: "Check in Anna Keller's booking, room 12?",
      doneTitle: "Checked in Anna Keller's booking, room 12",
      yesLabel: "Yes, check in",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "12 · Deluxe Double" },
        { label: "Arrival", value: "Sat 12 Dec" },
      ],
      effects: [
        "The guest arrives on Sat 12 Dec, not today.",
        "The check-in checklist is not ticked.",
      ],
    });
    // On the day of arrival somewhere on earth, no warning.
    const at = (now: string) =>
      writeChangeCard("booking_check_in@1", {
        propertyId: P,
        arguments: args,
        reader: oneRoom(),
        now: new Date(now),
        waiting: true,
      });
    expect((await at("2026-12-11T12:00:00Z")).effects[0]).toBe(
      "The check-in checklist is not ticked.",
    );
    expect((await at("2026-12-11T09:00:00Z")).effects[0]).toBe(
      "The guest arrives on Sat 12 Dec, not today.",
    );
    // The room's own nights when it has them.
    const ownNights = oneRoom((room) => ({
      ...room,
      stay: { checkIn: "2026-12-13", checkOut: "2026-12-15" },
    }));
    expect((await write("booking_check_in@1", args, ownNights)).details).toEqual([
      { label: "Booking", value: "VAY-1042 · 2 nights from Sun 13 Dec" },
      { label: "Room", value: "12 · Deluxe Double" },
      { label: "Arrival", value: "Sun 13 Dec" },
    ]);
    // Not a booking with more rooms (the PMS checks those in together), a line without a room,
    // one already checked in, a booking that ended, or a version that moved on.
    const expired = reader({
      booking: async () => ({ ...(await oneRoom().booking(P, BOOKING))!, status: "expired" }),
    });
    const noRoom = oneRoom((room) => ({ ...room, roomId: null, roomNumber: null }));
    const refused = [
      [args, reader()],
      [args, noRoom],
      [args, oneRoom((room) => ({ ...room, status: "checked_in" }))],
      [args, expired],
      [args, oneRoom((room) => ({ ...room, version: "2026-12-08T10:05:00.000Z" }))],
    ] as const;
    for (const [changed, read] of refused) {
      await expect(write("booking_check_in@1", changed, read)).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // After the answer the line is checked in: the card still reads, with no warning.
    expect(
      await write(
        "booking_check_in@1",
        args,
        oneRoom((room) => ({ ...room, status: "checked_in", version: "2026-12-09T09:41:00.000Z" })),
        false,
      ),
    ).toMatchObject({
      doneTitle: "Checked in Anna Keller's booking, room 12",
      effects: ["The check-in checklist is not ticked."],
    });
  });

  it("takes a check-in back (Undo's own change), only while the line is still checked in", async () => {
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      assignmentId: LINE,
      expectedVersion: LINE_VERSION,
    };
    const checkedIn = oneRoom((room) => ({ ...room, status: "checked_in" }));
    expect(await write("booking_check_in_reverse@1", args, checkedIn)).toEqual({
      question: "Take back the check-in of Anna Keller's booking, room 12?",
      doneTitle: "Took back the check-in of Anna Keller's booking, room 12",
      yesLabel: "Yes, take back the check-in",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "12 · Deluxe Double" },
      ],
      effects: [
        "The booking is back to not checked in, and its check-in record is deleted.",
        "Only if nobody changed the booking since.",
      ],
    });
    // Not checked in (any more), in the house, a booking with more rooms, or a version that moved on.
    const refused = [
      [args, oneRoom()],
      [args, oneRoom((room) => ({ ...room, status: "in_house" }))],
      [args, bookingRooms((room) => ({ ...room, status: "checked_in" }))],
      [
        args,
        oneRoom((room) => ({ ...room, status: "checked_in", version: "2026-12-08T10:05:00.000Z" })),
      ],
    ] as const;
    for (const [changed, read] of refused) {
      await expect(write("booking_check_in_reverse@1", changed, read)).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // After it ran the line is assigned again: the card still reads.
    expect(
      await write(
        "booking_check_in_reverse@1",
        args,
        oneRoom((room) => ({ ...room, version: "2026-12-09T09:45:00.000Z" })),
        false,
      ),
    ).toMatchObject({ doneTitle: "Took back the check-in of Anna Keller's booking, room 12" });
  });

  it("checks a guest out, recording which add-ons were delivered", async () => {
    const checkedIn = oneRoom((room) => ({ ...room, status: "checked_in" }));
    const args = {
      propertyId: P,
      guestBookingId: BOOKING,
      assignmentId: LINE,
      fulfilledAddonSelectionIds: [BREAKFAST.toUpperCase(), BREAKFAST2],
      expectedVersion: LINE_VERSION,
    };
    expect(await write("booking_check_out@1", args, checkedIn)).toEqual({
      question: "Check out Anna Keller's booking, room 12?",
      doneTitle: "Checked out Anna Keller's booking, room 12",
      yesLabel: "Yes, check out",
      details: [
        { label: "Booking", value: "VAY-1042 · 3 nights from Sat 12 Dec" },
        { label: "Room", value: "12 · Deluxe Double" },
        { label: "Departure", value: "Tue 15 Dec" },
        { label: "Add-ons delivered", value: "Breakfast" },
        { label: "Not delivered", value: "Airport transfer" },
      ],
      effects: [
        "The guest leaves on Tue 15 Dec, not today.",
        "The add-ons are recorded as delivered or not. This can't be changed later.",
        "No inspection is recorded, and open charges stay open.",
        "vayada can't undo a check-out.",
      ],
    });
    expect(
      (await write("booking_check_out@1", { ...args, fulfilledAddonSelectionIds: [] }, checkedIn))
        .details,
    ).toEqual(
      expect.arrayContaining([
        { label: "Add-ons delivered", value: "None" },
        { label: "Not delivered", value: "Breakfast and Airport transfer" },
      ]),
    );
    // In the house (in_house) is as good as checked in.
    expect(
      await write(
        "booking_check_out@1",
        args,
        oneRoom((room) => ({ ...room, status: "in_house" })),
      ),
    ).toMatchObject({ question: "Check out Anna Keller's booking, room 12?" });
    // A booking without add-ons: nothing to record.
    const noAddOns = reader({
      booking: async () => ({ ...(await checkedIn.booking(P, BOOKING))!, addOns: [] }),
    });
    const plain = await write(
      "booking_check_out@1",
      { ...args, fulfilledAddonSelectionIds: [] },
      noAddOns,
    );
    expect(plain.details.map((detail) => detail.label)).toEqual(["Booking", "Room", "Departure"]);
    expect(plain.effects).toEqual([
      "The guest leaves on Tue 15 Dec, not today.",
      "No inspection is recorded, and open charges stay open.",
      "vayada can't undo a check-out.",
    ]);
    // An older booking's one selection naming two add-ons is one add-on on the card.
    const older = reader({
      booking: async () => ({
        ...(await checkedIn.booking(P, BOOKING))!,
        addOns: [
          { selectionId: BREAKFAST, addonId: BREAKFAST_ADDON, name: "Breakfast" },
          { selectionId: BREAKFAST, addonId: BREAKFAST_ADDON, name: "Spa" },
        ],
      }),
    });
    expect(
      (
        await write(
          "booking_check_out@1",
          { ...args, fulfilledAddonSelectionIds: [BREAKFAST] },
          older,
        )
      ).details,
    ).toEqual(expect.arrayContaining([{ label: "Add-ons delivered", value: "Breakfast + Spa" }]));

    const refused = [
      // A booking with more rooms: the PMS checks those out together.
      [args, bookingRooms((room) => ({ ...room, status: "checked_in" }))],
      // An add-on on some of its days only, one that is not this booking's, or one named twice.
      [{ ...args, fulfilledAddonSelectionIds: [BREAKFAST] }, checkedIn],
      [
        { ...args, fulfilledAddonSelectionIds: ["a0a0a0a0-0000-4000-8000-000000000099"] },
        checkedIn,
      ],
      [{ ...args, fulfilledAddonSelectionIds: [BREAKFAST, BREAKFAST2, BREAKFAST] }, checkedIn],
      // Not checked in yet, or already out.
      [args, oneRoom()],
      [args, oneRoom((room) => ({ ...room, status: "checked_out" }))],
    ] as const;
    for (const [changed, read] of refused) {
      await expect(write("booking_check_out@1", changed, read)).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // One named twice is refused when the AI asks, as invalid input.
    expect(
      changeArgumentProblem("booking_check_out@1", {
        fulfilledAddonSelectionIds: [BREAKFAST, BREAKFAST.toUpperCase()],
      }),
    ).toBe("fulfilledAddonSelectionIds: an add-on is named twice");
    expect(changeArgumentProblem("booking_check_out@1", args)).toBeNull();
    // After the answer the room is out; the card reads the same, with no warning.
    const done = oneRoom((room) => ({ ...room, status: "checked_out" }));
    expect(await write("booking_check_out@1", args, done, false)).toMatchObject({
      doneTitle: "Checked out Anna Keller's booking, room 12",
      details: expect.arrayContaining([{ label: "Add-ons delivered", value: "Breakfast" }]),
      effects: [
        "The add-ons are recorded as delivered or not. This can't be changed later.",
        "No inspection is recorded, and open charges stay open.",
        "vayada can't undo a check-out.",
      ],
    });
  });

  it("books a room for a guest, with today's price and whether the guest gets an email", async () => {
    const totals: unknown[] = [];
    const booking = (overrides: Partial<CardReader> = {}) =>
      reader({
        ratePlanName: async (_property, roomTypeId, ratePlanId) =>
          roomTypeId === DELUXE && ratePlanId === "flex" ? "Flexible" : null,
        bookingTotal: async (_property, stay) => {
          totals.push(stay);
          return { amountDecimal: "360", currency: "EUR", pricingRevision: 3 };
        },
        autoRearrange: async () => false,
        ...overrides,
      });
    const stay = {
      roomId: R12,
      checkIn: "2026-12-12",
      checkOut: "2026-12-14",
      adults: 2,
      ratePlanId: "flex",
    };
    const args = {
      propertyId: P,
      guest: { firstName: "Anna", lastName: "Keller", email: "anna@example.com" },
      expectedPricingRevision: 3,
      directSource: "email",
      stays: [stay],
      payment: { expectedMethod: "pay_at_property" },
    };
    expect(await write("booking_create@1", args, booking())).toEqual({
      question: "Book Anna Keller into room 12, 2 nights from Sat 12 Dec?",
      doneTitle: "Booked Anna Keller into room 12, 2 nights from Sat 12 Dec",
      yesLabel: "Yes, book it",
      details: [
        { label: "Guest", value: "Anna Keller · 2 adults" },
        { label: "Email", value: "anna@example.com" },
        { label: "Stay", value: "2 nights, Sat 12 to Mon 14 Dec" },
        { label: "Room", value: "12 · Deluxe Double" },
        { label: "Rate plan", value: "Flexible" },
        { label: "Total", value: "EUR 360.00" },
        { label: "Payment", value: "Unpaid · pay at the hotel" },
        { label: "Source", value: "Email" },
      ],
      effects: [
        "vayada emails the booking confirmation to anna@example.com.",
        "Room 12 is taken for these nights. If channels are connected, they get the new availability.",
        "Nothing is charged: the booking is unpaid.",
        "The total is today's price. If it changes before you answer, nothing is booked.",
        "vayada can't undo a booking.",
      ],
    });
    // The total is the booking form's preview of exactly this stay.
    expect(totals.at(-1)).toEqual(stay);

    // Without an email the guest is told nothing.
    const noEmail = { ...args, guest: { ...args.guest, email: null } };
    const quiet = await write("booking_create@1", noEmail, booking());
    expect(quiet.details[1]).toEqual({ label: "Email", value: "None" });
    expect(quiet.effects[0]).toBe("The guest gets no email: the booking has no email address.");

    // Auto-rearrange may move it, or other bookings; a person who can't read the setting is
    // told it may. Linked room types are named; money keeps its currency's decimals.
    const effects = async (overrides: Partial<CardReader>) =>
      (await write("booking_create@1", args, booking(overrides))).effects.slice(1, -3);
    expect(await effects({ autoRearrange: async () => true })).toEqual([
      "Room 12 is taken for these nights. If channels are connected, they get the new availability.",
      "Auto-rearrange rooms is on: vayada may move this booking or other future ones of this room type to another room.",
    ]);
    expect(
      await effects({
        autoRearrange: async () => {
          throw new CardReadError("not_allowed");
        },
        linkedRoomTypeIds: async () => [SUITE],
      }),
    ).toEqual([
      "Room 12 is taken for these nights. If channels are connected, they get the new availability.",
      "Linked room types share these rooms, so their availability changes too: Garden Suite.",
      "If Auto-rearrange rooms is on, vayada may move this booking or other future ones of this room type to another room.",
    ]);
    const priced = (amountDecimal: string, currency: string) =>
      booking({ bookingTotal: async () => ({ amountDecimal, currency, pricingRevision: 3 }) });
    for (const [amount, currency, text] of [
      ["36000", "JPY", "JPY 36,000"],
      // vayada prices forint in fillér, where Intl shows whole forints.
      ["45000.5", "HUF", "HUF 45,000.50"],
    ] as const) {
      expect((await write("booking_create@1", args, priced(amount, currency))).details[5]).toEqual({
        label: "Total",
        value: text,
      });
    }

    // A changed price changes the card, so a Yes given to the old one no longer matches.
    const op = { id: "11111111-0000-4000-8000-000000000001", previewSha256: null };
    const dearer = priced("380", "EUR");
    expect(cardSha256(op, await write("booking_create@1", args, dearer))).not.toBe(
      cardSha256(op, await write("booking_create@1", args, booking())),
    );

    // After the answer the room is the booking's own: the card keeps who, when and where.
    expect(
      await write(
        "booking_create@1",
        args,
        reader({
          bookingTotal: async () => {
            throw new Error("not read after the answer");
          },
        }),
        false,
      ),
    ).toEqual({
      question: "Book Anna Keller into room 12, 2 nights from Sat 12 Dec?",
      doneTitle: "Booked Anna Keller into room 12, 2 nights from Sat 12 Dec",
      yesLabel: "Yes, book it",
      details: [
        { label: "Guest", value: "Anna Keller · 2 adults" },
        { label: "Email", value: "anna@example.com" },
        { label: "Stay", value: "2 nights, Sat 12 to Mon 14 Dec" },
        { label: "Room", value: "12 · Deluxe Double" },
      ],
      effects: [],
    });

    // Refused: a room that isn't the property's, a rate plan that isn't the room type's published
    // one, a stay the form can't price or prices from a newer publication, no nights, or a guest
    // without a name.
    const refused = [
      [{ ...args, stays: [{ ...stay, roomId: BLOCK }] }, booking()],
      [{ ...args, stays: [{ ...stay, ratePlanId: "gone" }] }, booking()],
      [args, booking({ bookingTotal: async () => null })],
      // Priced from a newer publication than the one read when the AI asked.
      [
        args,
        booking({
          bookingTotal: async () => ({ amountDecimal: "360", currency: "EUR", pricingRevision: 4 }),
        }),
      ],
      [{ ...args, stays: [{ ...stay, checkOut: "2026-12-12" }] }, booking()],
      [{ ...args, guest: { ...args.guest, firstName: " ", lastName: "" } }, booking()],
      [{ ...args, stays: [stay, stay] }, booking()],
    ] as const;
    for (const [changed, read] of refused) {
      await expect(write("booking_create@1", changed, read)).rejects.toThrow(
        CardTargetMissingError,
      );
    }
    // A reader that can't price, or a failed setting read, can't write the card now.
    await expect(write("booking_create@1", args, reader())).rejects.toThrow(CardReadError);
    await expect(
      write(
        "booking_create@1",
        args,
        booking({
          autoRearrange: async () => {
            throw new CardReadError("unavailable");
          },
        }),
      ),
    ).rejects.toThrow(CardReadError);

    // The AI is told at once about a stay of no nights or of more than 30.
    const nights = (checkOut: string) =>
      changeArgumentProblem("booking_create@1", { ...args, stays: [{ ...stay, checkOut }] });
    expect(nights("2026-12-14")).toBeNull();
    expect(nights("2027-01-11")).toBeNull();
    expect(nights("2026-12-12")).toBe("stays[0].checkOut: must be after checkIn");
    expect(nights("2027-01-12")).toBe("stays[0].checkOut: at most 30 nights");
  });

  it("makes a promo code, switched off, with its limits on the card (VAY-2527)", async () => {
    const args = {
      propertyId: P,
      code: "WINTER15",
      discountType: "percentage",
      discountValue: "15.00",
      validUntil: "2027-01-31",
      maxUses: 10,
      isActive: false,
    };
    expect(await write("promo_code_create@1", args)).toEqual({
      question: "Create the promo code WINTER15?",
      doneTitle: "Created the promo code WINTER15",
      yesLabel: "Yes, create the code",
      details: [
        { label: "Code", value: "WINTER15" },
        { label: "Discount", value: "15% off" },
        { label: "Valid", value: "Until Sun 31 Jan 2027" },
        { label: "Uses", value: "10 bookings at most" },
        { label: "Rooms", value: "All rooms" },
        { label: "Stays", value: "Any dates" },
      ],
      effects: [
        "The code starts switched off. Guests can use it only after someone turns it on in " +
          "Booking Admin › Promos.",
        "Guests aren't told anything.",
      ],
    });
    const some = await write("promo_code_create@1", {
      ...args,
      validFrom: "2026-12-10",
      stayDateFrom: "2027-01-04",
      stayDateUntil: "2027-01-28",
      applicableRoomIds: [DELUXE, SUITE],
      maxUses: 1,
    });
    expect(some.details).toEqual(
      expect.arrayContaining([
        { label: "Valid", value: "Thu 10 Dec 2026 to Sun 31 Jan 2027" },
        { label: "Uses", value: "1 booking at most" },
        { label: "Rooms", value: "Deluxe Double and Garden Suite" },
        { label: "Stays", value: "Mon 4 Jan 2027 to Thu 28 Jan 2027" },
      ]),
    );
    expect(
      changeArgumentProblem("promo_code_create@1", {
        validFrom: "2027-02-01",
        validUntil: "2027-01-31",
      }),
    ).toBe("validUntil: must not be before validFrom");
    expect(
      changeArgumentProblem("promo_code_create@1", {
        stayDateFrom: "2027-02-01",
        stayDateUntil: "2027-01-31",
      }),
    ).toBe("stayDateUntil: must not be before stayDateFrom");
  });

  it("refuses a promo code past the AI's limits in vayada's words, naming each limit (VAY-2527)", () => {
    const inside = {
      discountType: "percentage",
      discountValue: "20",
      validUntil: "2027-03-09",
      maxUses: 20,
      isActive: false,
    };
    expect(changeLimitProblem("promo_code_create@1", inside, NOW)).toBeNull();
    // Only promo codes have limits of their own.
    expect(changeLimitProblem("room_block_create@1", {}, NOW)).toBeNull();
    const limits = [
      "An amount off: a code made by AI takes a percentage, at most 20% off.",
      "Ends Wed 10 Mar 2027: at most 90 days away (Tue 9 Mar 2027).",
      "21 uses: at most 20 uses.",
      "Switched on: a code made by AI starts switched off.",
    ];
    expect(
      changeLimitProblem(
        "promo_code_create@1",
        {
          discountType: "fixed",
          discountValue: "30",
          validUntil: "2027-03-10",
          maxUses: 21,
          isActive: true,
        },
        NOW,
      ),
    ).toEqual({
      message: [
        "vayada can't make this code. Codes made by AI can be at most 20% off, need an end date " +
          "at most 90 days away and at most 20 uses.",
        ...limits,
        "The person can make this code by hand in Booking Admin › Promos.",
      ].join("\n"),
      limits,
    });
  });

  it("binds a Yes to the card's exact text, its operation and its preview", async () => {
    const args = { propertyId: P, threadId: THREAD, expectedThreadVersion: 4 };
    const card = await write("thread_mark_done@1", args);
    const renamed = await write(
      "thread_mark_done@1",
      args,
      reader({
        thread: async () => ({
          version: 4,
          guestName: "Anna Keller-Brandt",
          channel: "ota",
          providerChannel: "Airbnb",
          lastMessageAt: "2026-12-09T08:00:00.000Z",
        }),
      }),
    );
    const op = { id: "11111111-0000-4000-8000-000000000001", previewSha256: null };
    expect(cardSha256(op, card)).toBe(cardSha256(op, await write("thread_mark_done@1", args)));
    expect(cardSha256(op, renamed)).not.toBe(cardSha256(op, card));
    expect(cardSha256({ ...op, id: "11111111-0000-4000-8000-000000000002" }, card)).not.toBe(
      cardSha256(op, card),
    );
    expect(cardSha256({ ...op, previewSha256: "a".repeat(64) }, card)).not.toBe(
      cardSha256(op, card),
    );
    // An action without a card is never shown.
    await expect(write("thread_mark_done@2", args)).rejects.toThrow(CardTargetMissingError);
  });
});
