import { describe, expect, it } from "vitest";

import { phoneKeyOf, replyTextCandidates } from "./pmsInboxReplyDrafts.js";

describe("what in a reply could name another booking (VAY-2527)", () => {
  it("finds emails, phone numbers and booking references, whatever their case and spacing", () => {
    expect(
      replyTextCandidates(
        "Hi! Anna.Test+1@Example.TEST asked too. Call +49 (171) 123-4567 or 0171 1234567. " +
          "Your booking is vay-0123456789abcdef0123456789abcdef, hers PMS-0123456789AB.",
      ),
    ).toEqual({
      emails: ["anna.test+1@example.test"],
      phoneRuns: ["491711234567", "01711234567"],
      references: ["VAY-0123456789ABCDEF0123456789ABCDEF", "PMS-0123456789AB"],
    });
  });

  it("reads no phone number into an email, a time or a short number", () => {
    expect(replyTextCandidates("Mail 491711234567@example.test, check-in 14:00, room 12.")).toEqual(
      {
        emails: ["491711234567@example.test"],
        phoneRuns: [],
        references: [],
      },
    );
    expect(replyTextCandidates("Breakfast runs until 11. See you soon!")).toEqual({
      emails: [],
      phoneRuns: [],
      references: [],
    });
  });

  it("keeps a phone number run on into the next number, and ends a run at a line break", () => {
    expect(replyTextCandidates("Call 0171 1234567 (2 guests).").phoneRuns).toEqual([
      "017112345672",
    ]);
    expect(replyTextCandidates("Phone: +49 171 1234567\n2 adults").phoneRuns).toEqual([
      "491711234567",
    ]);
    expect(replyTextCandidates("+44 20 7946 0958 / 2 nights").phoneRuns).toEqual(["4420794609582"]);
  });

  it("reads a phone number written with no-break spaces or Unicode dashes", () => {
    expect(replyTextCandidates("Call +49\u00a0171\u2009123\u20134567.").phoneRuns).toEqual([
      "491711234567",
    ]);
    expect(replyTextCandidates("Call 0171\u202f1234\u2011567.").phoneRuns).toEqual(["01711234567"]);
  });

  it("compares phone numbers by their last 9 digits, short ones whole", () => {
    expect(phoneKeyOf("491711234567")).toBe("711234567");
    expect(phoneKeyOf("01711234567")).toBe("711234567");
    expect(phoneKeyOf("1234567")).toBe("1234567");
    expect(phoneKeyOf("123456")).toBeNull();
  });
});
