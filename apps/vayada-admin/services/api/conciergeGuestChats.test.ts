import { describe, expect, it } from "vitest";
import {
  dayLabel,
  guestLabel,
  hotelLabel,
  instagramUsername,
  messagesGone,
  type GuestChat,
} from "./conciergeGuestChats";

const chat = (overrides: Partial<GuestChat> = {}): GuestChat => ({
  conversationId: "c0000000-0000-4000-8000-000000000001",
  propertyId: "p0000000-0000-4000-8000-000000000001",
  hotelName: "Villa Sereno",
  hotelAccount: "villasereno",
  guestUsername: "mara.travels",
  guestName: "Mara T.",
  status: "handed_over",
  lastGuestMessageAt: "2026-12-03T22:30:00.000Z",
  messages: 12,
  ...overrides,
});

describe("Concierge privacy requests (VAY-2553)", () => {
  it("takes the username as the guest wrote it: a leading @, capitals and spaces are fine", () => {
    expect(instagramUsername("  @Mara.Travels ")).toBe("mara.travels");
    expect(instagramUsername("mara_travels.2")).toBe("mara_travels.2");
    expect(instagramUsername("mara travels")).toBeNull();
    expect(instagramUsername("@")).toBeNull();
    expect(instagramUsername("a".repeat(31))).toBeNull();
  });

  it("labels each match with its hotel and the guest", () => {
    expect(hotelLabel(chat())).toBe("Villa Sereno");
    expect(hotelLabel(chat({ hotelName: " " }))).toBe("Unnamed hotel");
    expect(guestLabel(chat())).toBe("Mara T. · @mara.travels");
    expect(guestLabel(chat({ guestName: null }))).toBe("@mara.travels");
    expect(dayLabel("2026-12-03T22:30:00.000Z")).toBe("3 Dec 2026");
    expect(dayLabel(null)).toBe("—");
  });

  it("says how many messages go", () => {
    expect(messagesGone(12)).toBe("the text of all 12 messages and replies");
    expect(messagesGone(1)).toBe("the text of its 1 message");
    expect(messagesGone(0)).toBe("the text of its messages and replies");
  });
});
