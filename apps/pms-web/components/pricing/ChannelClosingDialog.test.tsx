import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ lang: "en" as "en" | "de" }));
vi.mock("@/lib/i18n", async () => {
  const catalogs = {
    en: (await import("../../messages/en.json")).default as Record<string, string>,
    de: (await import("../../messages/de.json")).default as Record<string, string>,
  };
  const t = (key: string, params: Record<string, string | number> = {}) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
      catalogs[i18n.lang][key] ?? key,
    );
  return { useTranslation: () => ({ t, locale: i18n.lang }) };
});

import ConfirmDialog from "@/components/ConfirmDialog";

import { ChannelClosingDialog } from "./ChannelClosingDialog";
import type { ClosingReason } from "./channelClosing";

vi.mock("@/components/ConfirmDialog", () => ({ default: () => null }));

type Asked = [name: string | null, ...ClosingReason[]][];
const asked = (offers: Asked, known = true, settingUp: Asked = []) => {
  let view!: ReactTestRenderer;
  act(() => {
    view = create(
      <ChannelClosingDialog
        offers={offers.map(([name, ...reasons], index) => ({
          roomTypeId: "suite",
          offerId: String(index),
          reasons,
          name,
        }))}
        settingUp={settingUp.map(([name, ...reasons], index) => ({
          roomTypeId: "suite",
          offerId: `new-${index}`,
          reasons,
          name,
        }))}
        known={known}
        onSave={() => undefined}
        onCancel={() => undefined}
      />,
    );
  });
  const { title, message } = view.root.findByType(ConfirmDialog).props;
  return { title, message };
};

describe("VAY-2694: the question before a save closes offers on the channels", () => {
  afterEach(() => {
    i18n.lang = "en";
  });

  it("says what closes, and the way back for exactly what changed", () => {
    expect(asked([[null, "meals"]])).toEqual({
      title: "Close this offer on Booking.com and Airbnb?",
      message:
        "Saving closes this offer on Booking.com and Airbnb until vayada updates it. We're alerted automatically. To reopen it right away, change the meals back.",
    });
    expect(
      asked([
        ["Flexible (Alpine Suite)", "meals", "currency"],
        ["Flexible (Lake Loft)", "currency"],
      ]),
    ).toEqual({
      title: "Close these offers on Booking.com and Airbnb?",
      message:
        "Flexible (Alpine Suite) and Flexible (Lake Loft): Saving closes these offers on Booking.com and Airbnb until vayada updates them. We're alerted automatically. To reopen them right away, change the meals and the currency back.",
    });
  });

  it("says that a deleted offer doesn't come back, and promises no alert for it", () => {
    const gone = asked([["Breakfast included", "removed"]]);
    expect(gone.title).toBe("Take this offer off Booking.com and Airbnb?");
    expect(gone.message).toMatch(
      /^Breakfast included: Saving takes this offer off Booking\.com and Airbnb for good\..* cancel and discard your changes\.$/,
    );
    expect(gone.message).not.toContain("alerted");
    // Both at once: each is said, the closing first.
    const both = asked([
      ["Flexible", "meals"],
      ["Breakfast included", "removed"],
    ]);
    expect(both.title).toBe("Close this offer on Booking.com and Airbnb?");
    expect(both.message).toMatch(/^Flexible: Saving closes .* Breakfast included: Saving takes /);
  });

  it("says if when it isn't known, and all of it in German, with Sie", () => {
    expect(asked([[null, "meals"]], false)).toMatchObject({
      title: "Save this change?",
      message: expect.stringContaining(
        "If you sell this offer on Booking.com or Airbnb, saving closes",
      ),
    });
    expect(asked([[null, "removed"]], false).message).toContain("If you sell this offer");
    i18n.lang = "de";
    expect(asked([[null, "meals"]])).toEqual({
      title: "Dieses Angebot auf Booking.com und Airbnb schließen?",
      message:
        "Durch das Speichern wird dieses Angebot auf Booking.com und Airbnb geschlossen, bis vayada es aktualisiert. Wir werden automatisch benachrichtigt. Um es sofort wieder zu öffnen, machen Sie die Änderung der Verpflegung rückgängig.",
    });
    for (const reason of ["guests", "currency", "removed"] as const)
      for (const known of [true, false])
        for (const offers of [
          [[null, reason]],
          [
            [null, reason],
            [null, reason],
          ],
        ] as const) {
          const { title, message } = asked(offers as never, known);
          expect(`${title} ${message}`).not.toMatch(/pricing\.closing|[{}]/);
          // The PMS speaks to the hotel with "Sie": no "du" in these texts.
          expect(`${title} ${message}`).not.toMatch(
            /\b(du|dich|dir|dein\w*|mach|brich|verwirf)\b/i,
          );
        }
  });

  // VAY-2709: an offer still being set up on Booking.com and Airbnb.
  it("says that deleting an offer being set up stops it, and that a change starts it again", () => {
    i18n.lang = "en";
    expect(asked([], true, [[null, "removed"]])).toEqual({
      title: "Stop setting up this offer on Booking.com and Airbnb?",
      message:
        "This offer is being set up on Booking.com and Airbnb right now. If you delete it, set-up stops and it's never sold there. To keep it, cancel and discard your changes.",
    });
    expect(asked([], true, [["Breakfast", "meals", "currency"]])).toEqual({
      title: "Set up this offer again on Booking.com and Airbnb?",
      message:
        "Breakfast: This offer is being set up on Booking.com and Airbnb right now. If you save this change, set-up starts again from the beginning. To let it finish, change the meals and the currency back.",
    });
    // One save that also closes a live offer: one dialog, with today's title, naming each.
    const both = asked([["Flexible", "meals"]], true, [["Breakfast", "removed"]]);
    expect(both.title).toBe("Close this offer on Booking.com and Airbnb?");
    expect(both.message).toContain("Flexible: Saving closes this offer");
    expect(both.message).toContain("Breakfast: This offer is being set up");
    i18n.lang = "de";
    expect(asked([], true, [[null, "guests"]])).toEqual({
      title: "Dieses Angebot auf Booking.com und Airbnb neu einrichten?",
      message:
        "Dieses Angebot wird auf Booking.com und Airbnb gerade eingerichtet. Wenn Sie diese Änderung speichern, beginnt die Einrichtung von vorn. Damit sie abgeschlossen wird, machen Sie die Änderung der Gästezahl rückgängig.",
    });
    i18n.lang = "en";
  });
});
