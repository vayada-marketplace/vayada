import { describe, expect, it } from "vitest";

import {
  selfServeGuestWarning,
  selfServePlaceRates,
  type SelfServeRateSays,
  type SelfServeVayadaRoom,
} from "./index.js";

describe("selfServeGuestWarning", () => {
  it("warns only when the channel sells the room for more guests than the vayada room takes", () => {
    expect(selfServeGuestWarning({ maxGuests: 4 }, { maxGuests: 2 })).toBe(true);
    expect(selfServeGuestWarning({ maxGuests: 2 }, { maxGuests: 2 })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 1 }, { maxGuests: 2 })).toBe(false);
  });

  it("never warns on a count either side doesn't give, or on Don't sell", () => {
    expect(selfServeGuestWarning({ maxGuests: null }, { maxGuests: 2 })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 4 }, { maxGuests: null })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 4 }, null)).toBe(false);
  });
});

describe("selfServePlaceRates", () => {
  type Offer = SelfServeVayadaRoom["offers"][number];
  const offer = (
    id: string,
    meal: Offer["nameKey"]["meal"],
    cancellation: Offer["nameKey"]["cancellation"],
    offerId: string | null = id,
  ): Offer => ({
    offerId,
    name: id,
    nameKey: { meal, cancellation, days: null, number: null },
    mealPlan: meal,
    maxGuests: 2,
  });
  const flexible = offer("flex", "room_only", "free");
  const partial = offer("part", "room_only", "partial_refund");
  const fixed = offer("nr", "room_only", "non_refundable");
  const breakfast = offer("bb", "breakfast", "free");
  const fixedBreakfast = offer("bbnr", "breakfast", "non_refundable");
  const place = (says: Partial<SelfServeRateSays>, offers: readonly Offer[]) => {
    const rate = {
      externalRateId: "r",
      name: "Rate",
      says: { meal: null, mealSure: true, cancellation: null, ...says },
    };
    const [placed] = selfServePlaceRates({ rates: [rate] }, { offers });
    return [placed!.offer?.name ?? null, placed!.mealAssumed];
  };

  it("sells every rate at a room's only offer, unless it states more meals than that has", () => {
    expect(place({}, [breakfast])).toEqual(["bb", false]);
    expect(place({ meal: "room_only", cancellation: "free" }, [fixedBreakfast])).toEqual([
      "bbnr",
      false,
    ]);
    expect(place({ cancellation: "unclear" }, [flexible])).toEqual(["flex", false]);
    expect(place({ meal: "breakfast" }, [flexible])).toEqual([null, false]);
    expect(place({ meal: "half_board" }, [breakfast])).toEqual([null, false]);
    expect(place({ meal: "unclear" }, [breakfast])).toEqual([null, false]);
    expect(place({ meal: "unclear" }, [offer("ai", "all_inclusive", "free")])).toEqual([
      "ai",
      false,
    ]);
    expect(place({}, [])).toEqual([null, false]);
  });

  it("keeps the meals and the terms a rate states", () => {
    const offers = [partial, flexible, fixed, breakfast];
    expect(place({ meal: "breakfast" }, offers)).toEqual(["bb", false]);
    expect(place({ meal: "half_board" }, offers)).toEqual([null, false]);
    expect(place({ meal: "room_only", cancellation: "free" }, offers)).toEqual(["flex", false]);
    expect(place({ meal: "room_only", cancellation: "partial_refund" }, offers)).toEqual([
      "part",
      false,
    ]);
    expect(place({ meal: "room_only", cancellation: "non_refundable" }, offers)).toEqual([
      "nr",
      false,
    ]);
    // Next best is the other refundable offer, never the cheaper non-refundable one, and not back.
    expect(place({ cancellation: "free" }, [fixed, partial])).toEqual(["part", false]);
    expect(place({ cancellation: "free", meal: "room_only" }, [fixed, breakfast])).toEqual([
      null,
      false,
    ]);
    expect(place({ cancellation: "non_refundable" }, [flexible, partial])).toEqual([null, false]);
  });

  it("doesn't sell a rate it can't read", () => {
    expect(place({ meal: "unclear" }, [flexible, breakfast])).toEqual([null, false]);
    expect(place({ cancellation: "unclear" }, [flexible, breakfast])).toEqual([null, false]);
  });

  it("asks about meals only where a rate is silent and another offer has more", () => {
    expect(place({}, [breakfast, flexible])).toEqual(["flex", true]);
    expect(place({ cancellation: "non_refundable" }, [flexible, fixedBreakfast, fixed])).toEqual([
      "nr",
      true,
    ]);
    expect(place({ meal: "room_only" }, [breakfast, flexible])).toEqual(["flex", false]);
    expect(place({}, [flexible, partial, fixed])).toEqual(["flex", false]);
    // Words the API doesn't know may name a meal ("Petit déjeuner inclus"), whatever the room's offers.
    expect(place({ mealSure: false }, [flexible, partial, fixed])).toEqual(["flex", true]);
    expect(place({ mealSure: false }, [flexible])).toEqual(["flex", true]);
    // It already sells with the most meals the room has.
    expect(place({ cancellation: "non_refundable" }, [flexible, fixedBreakfast])).toEqual([
      "bbnr",
      false,
    ]);
  });

  it("asks about a stated meal when the name isn't fully known, also at a room's only offer", () => {
    const unsure = { meal: "breakfast", mealSure: false } as const;
    expect(place(unsure, [flexible, breakfast])).toEqual(["bb", true]);
    expect(place(unsure, [breakfast])).toEqual(["bb", true]);
    expect(place(unsure, [flexible])).toEqual([null, false]);
    // Nothing has more meals than all-inclusive.
    const allIn = offer("ai", "all_inclusive", "free");
    expect(place(unsure, [allIn])).toEqual(["ai", false]);
    expect(place({ meal: "all_inclusive", mealSure: false }, [flexible, allIn])).toEqual([
      "ai",
      false,
    ]);
  });

  it("gives a rate without terms the offer that refunds, not a cheaper non-refundable one", () => {
    expect(place({}, [fixed, breakfast])).toEqual(["bb", false]);
    expect(place({ meal: "breakfast" }, [flexible, fixedBreakfast])).toEqual([null, false]);
    expect(place({}, [fixedBreakfast, fixed])).toEqual(["nr", true]);
  });

  it("names the offer a rate belongs to when Channex has no rate for it yet, and doesn't sell it", () => {
    const waiting = offer("bb", "breakfast", "free", null);
    const [placed] = selfServePlaceRates(
      {
        rates: [
          {
            externalRateId: "r",
            name: "Breakfast",
            says: { meal: "breakfast", mealSure: true, cancellation: null },
          },
        ],
      },
      { offers: [flexible, waiting] },
    );
    expect(placed).toEqual({ externalRateId: "r", offer: waiting, mealAssumed: false });
    expect(place({}, [offer("flex", "room_only", "free", null), breakfast])).toEqual([
      "flex",
      false,
    ]);
  });
});
