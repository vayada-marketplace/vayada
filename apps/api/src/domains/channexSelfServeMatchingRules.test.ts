import { describe, expect, it } from "vitest";

import { cancellationOf, mealOf, rateSays, suggestRooms } from "./channexSelfServeMatchingRules.js";

describe("VAY-2657 matching rules: the meals a text states", () => {
  it.each([
    ["Room only", "room_only"],
    ["room_only", "room_only"],
    ["Nur Übernachtung", "room_only"],
    ["No meals included", "room_only"],
    ["Without breakfast", "room_only"],
    ["W/o breakfast", "room_only"],
    ["No breakfast", "room_only"],
    ["kein Frühstück", "room_only"],
    ["exkl. Frühstück", "room_only"],
    ["Breakfast not included", "room_only"],
    ["Breakfast: not included", "room_only"],
    ["Breakfast (not included)", "room_only"],
    ["Doesn't include breakfast", "room_only"],
    ["Room only, without breakfast", "room_only"],
    ["Breakfast included", "breakfast"],
    ["Bed & Breakfast", "breakfast"],
    ["Mit Frühstück", "breakfast"],
    ["Frühstücksbuffet inklusive", "breakfast"],
    ["inkl. Frühstücksbuffet", "breakfast"],
    ["Rate mit ÜF", "breakfast"],
    // "Only" and "no" that aren't about the meal.
    ["Adults only room, breakfast included", "breakfast"],
    ["Members only: room with breakfast", "breakfast"],
    ["Refundable: no, breakfast included", "breakfast"],
    ["Breakfast, not refundable", "breakfast"],
    ["Non-refundable breakfast", "breakfast"],
    ["No refund, breakfast included", "breakfast"],
    ["Frühstück, nicht erstattbar", "breakfast"],
    ["Breakfast & dinner included", "half_board"],
    ["Dinner, bed and breakfast plan", "half_board"],
    ["Modified American plan", "half_board"],
    ["Halbpension", "half_board"],
    ["Halfboard", "half_board"],
    ["Rate mit HP", "half_board"],
    ["Half board (breakfast and dinner)", "half_board"],
    ["Breakfast, lunch & dinner", "full_board"],
    ["Frühstück, Mittag- und Abendessen", "full_board"],
    ["American plan", "full_board"],
    ["Fullboard", "full_board"],
    ["full-board", "full_board"],
    ["All\u2011inclusive", "all_inclusive"],
    ["All incl.", "all_inclusive"],
    // Meals are mentioned, but not in a way that can be read in full.
    ["Room only + breakfast", "unclear"],
    ["Verwöhnpension", "unclear"],
    ["Dreiviertelpension", "unclear"],
    ["Dinner included", "unclear"],
    ["Lunch included", "unclear"],
    ["Breakfast and lunch", "unclear"],
    ["Breakfast, no dinner", "unclear"],
    ["Half board, lunch included", "unclear"],
    ["Half board or full board", "unclear"],
    ["Half board not included", "unclear"],
    ["Breakfast at extra cost", "unclear"],
    ["Breakfast (optional)", "unclear"],
    ["Frühstück gegen Aufpreis", "unclear"],
    ["Breakfast isn't part of this rate", "unclear"],
    ["Meals on request", "unclear"],
    ["Buffet included", "unclear"],
    ["Everything, all included", null],
    // A word beside the meal that isn't known to change nothing: never guessed.
    ["Zimmer mit Frühstück exkl. Minibar", "unclear"],
    ["Breakfast excl. weekends", "unclear"],
    ["Frühstück (auf Anfrage)", "unclear"],
    ["Frühstück: vor Ort zahlbar", "unclear"],
    ["Breakfast (can be added)", "unclear"],
    ["Frühstück, Kaffee und Kuchen", "unclear"],
    ["Breakfast, BBQ evening", "unclear"],
    ["Breakfast or dinner", "unclear"],
    ["Breakfast 50% off", "unclear"],
    ["Gourmet Package", "unclear"],
    ["Kein Frühstücksaufpreis", "unclear"],
    ["Frühstück & 3-Gang-Menü", "unclear"],
    ["Breakfast + 1 main meal", "unclear"],
    ["Breakfast for 1 person", "unclear"],
    ["Half board excl. drinks", "unclear"],
    ["Breakfast (15 EUR extra)", "unclear"],
    ["Breakfast (€15)", "unclear"],
    ["Frühstück (gegen Aufpreis)", "unclear"],
    ["Frühstück (nicht im Preis enthalten)", "unclear"],
    ["Breakfast included, except Sundays", "unclear"],
    // Words that are known to change nothing.
    ["B&B no prepayment", "breakfast"],
    ["Zimmer mit Frühstück exkl. Kurtaxe", "breakfast"],
    ["B&B excl. city tax", "breakfast"],
    ["Übernachtung mit Frühstück", "breakfast"],
    ["Doppelzimmer mit Frühstück", "breakfast"],
    ["Breakfast for 2", "breakfast"],
    ["Min. 3 nights, breakfast included", "breakfast"],
    ["Breakfast included, no pets", "breakfast"],
    ["Early Booker 10%, breakfast included", "breakfast"],
    ["BAR BB", "breakfast"],
    ["Frühbucher 10% inkl. Frühstück", "breakfast"],
    ["BB NR", "breakfast"],
    ["RO Flex", "room_only"],
    ["Termasuk sarapan", "breakfast"],
    ["Standard Rate with welcome drink", null],
    ["Zimmer mit Poolzugang", null],
    ["Breakfast included, no credit card needed", "breakfast"],
    ["Early Booker Deal with Breakfast", "breakfast"],
    ["Full English Breakfast", "breakfast"],
    ["Breakfast + Airport transfer", "breakfast"],
    ["Breakfast (15), free cancellation", "unclear"],
    ["Breakfast buffet included", "breakfast"],
    ["Kostenloses Frühstück", "breakfast"],
    ["Free cancellation until 7 days before arrival, breakfast included", "breakfast"],
    ["Breakfast included, min 3 nights", "breakfast"],
    ["Zimmer Nr. 5", null],
    ["Romantic Getaway 2026", null],
    ["Standard Rate", null],
    ["Non-refundable Rate", null],
    ["Adults only", null],
  ] as const)("%s: %s", (text, meal) => {
    expect(mealOf(text).meal).toBe(meal);
  });

  it.each([
    // Nothing unknown beside the meal.
    ["Breakfast included", "breakfast", true],
    ["Übernachtung mit Frühstück", "breakfast", true],
    ["Standard Rate", null, true],
    // What connect stores for every Airbnb listing.
    ["Airbnb price", null, true],
    ["Wochenpreis", null, true],
    ["Advance Purchase 30 days", null, true],
    // Breakfast in languages these rules don't know: not read, but never taken for "says nothing".
    ["Petit déjeuner inclus", null, false],
    ["Colazione inclusa", null, false],
    ["Ontbijt inbegrepen", null, false],
    ["Desayuno incluido", null, false],
    ["Завтрак включен", null, false],
    ["含早餐", null, false],
    ["Mëngjes i përfshirë", null, false],
    ["Seaside Escape", null, false],
    // An unknown word: the meal is known, whether there's more isn't. The owner confirms.
    ["Breakfast Seaside Package", "breakfast", false],
    ["Sunday breakfast special", "breakfast", false],
    // Also in a part of its own: it may be more food.
    ["Frühstück, Themenbankett", "breakfast", false],
    ["Breakfast, seafood platter", "breakfast", false],
    ["All inclusive light", "all_inclusive", false],
    ["Room only Seaside Package", "room_only", false],
    ["Halbpension Bergzauber", "half_board", false],
  ] as const)("%s: %s, for sure: %s", (text, meal, mealSure) => {
    expect(mealOf(text)).toEqual({ meal, mealSure });
  });
});

describe("VAY-2657 matching rules: the cancellation a text states", () => {
  it.each([
    ["Non-refundable", "non_refundable"],
    ["Non\u2011refundable", "non_refundable"],
    ["Non–refundable", "non_refundable"],
    ["Nonrefundable", "non_refundable"],
    ["Refundable: no", "non_refundable"],
    ["Not flexible", "non_refundable"],
    ["Non-flex", "non_refundable"],
    ["No free cancellation", "non_refundable"],
    ["Free cancellation not available", "non_refundable"],
    ["Non-cancellable", "non_refundable"],
    ["Nicht-erstattbar", "non_refundable"],
    ["Nicht rückerstattbar", "non_refundable"],
    ["Nicht erstattungsfähig", "non_refundable"],
    ["Nicht kostenlos stornierbar", "non_refundable"],
    ["Stornierung nicht möglich", "non_refundable"],
    ["Free cancellation", "free"],
    ["Free cancellation until 7 days before arrival", "free"],
    ["No cancellation fee", "free"],
    ["No cancellation penalty", "free"],
    ["Flexible Rate", "free"],
    ["Flexibler Tarif", "free"],
    ["Fully refundable", "free"],
    ["Kostenlose Stornierung", "free"],
    ["Partially refundable", "partial_refund"],
    ["Partly refundable", "partial_refund"],
    ["Semi-flexible", "partial_refund"],
    ["Teilweise Erstattung", "partial_refund"],
    // Two statements, or one that can't be read.
    ["Free cancellation until 7 days before arrival, then non-refundable", "unclear"],
    ["Non-refundable deposit, free cancellation", "unclear"],
    ["See our cancellation policy", "unclear"],
    ["Stornobedingungen beachten", "unclear"],
    ["Standard Rate", null],
    ["Breakfast, no dinner", null],
    ["Breakfast not included", null],
    // A limit or a second condition beside a refusal.
    ["Nicht stornierbar ab 7 Tage vor Anreise", "unclear"],
    ["No refund within 48 hours", "unclear"],
    ["No cancellation or change fees", "unclear"],
    ["Refundable, except deposit", "unclear"],
    ["Zimmer NR", "unclear"],
    ["BB N/R", "non_refundable"],
    ["BB NR", "non_refundable"],
    ["Early Booker 10% - Non refundable", "non_refundable"],
    ["Nicht stornierbarer Tarif", "non_refundable"],
    ["Sparpreis nicht erstattbar", "non_refundable"],
    ["Non-refundable (after check-in)", "unclear"],
    ["Nicht erstattbar (kurz vor Anreise)", "unclear"],
    ["Non-refundable deposit", "unclear"],
    ["50% refundable", "partial_refund"],
    ["100% refundable", "free"],
    ["100 % erstattbar", "free"],
    ["0% refund", "non_refundable"],
    ["Non-refundable (within a week of arrival)", "unclear"],
    ["BAR Flexible", "free"],
    ["Flexible - 1 day", "free"],
    ["Free cancellation - 1 day before arrival", "free"],
    ["Flex 24h", "free"],
    ["Stornierung bis 18 Uhr am Anreisetag", "free"],
    ["Cancellation until 6 pm on the day of arrival", "free"],
    ["Keine Stornierung bis 7 Tage vor Anreise", "unclear"],
    ["Kostenlose Stornierung bis 18:00 Uhr", "free"],
    // Words that aren't known beside a free cancellation: the dearest offer, so nothing is given away.
    ["Seaside Flexible", "free"],
    ["Free cancellation within 24 hours", "unclear"],
    ["Seaside Non-refundable", "unclear"],
    ["Fully refundable no prepayment", "free"],
    ["Flexrate", "free"],
    ["Fully Flexible Rate", "free"],
    ["Free cancellation - 14 days", "free"],
    ["Non-refundable - 14 days", "unclear"],
    ["Flextarif", "free"],
    ["Stornierung kostenlos", "free"],
    ["Flexible cancellation policy", "free"],
    ["Free Cancel", "free"],
    ["Non-refundable, breakfast included", "non_refundable"],
    ["Kostenlos stornierbar bis 14 Tage vor Anreise", "free"],
  ] as const)("%s: %s", (text, cancellation) => {
    expect(cancellationOf(text)).toBe(cancellation);
  });
});

describe("VAY-2657 matching rules: what a rate says", () => {
  const says = (name: string, mealPlan: string | null = null, refundable: boolean | null = null) =>
    rateSays({ name, mealPlan, refundable });

  it("takes the channel's own fields, and the name where they're silent", () => {
    expect(says("Rate 1", "breakfast", true)).toEqual({
      meal: "breakfast",
      mealSure: true,
      cancellation: "free",
    });
    expect(says("Rate 2", "MAP", false)).toEqual({
      meal: "half_board",
      mealSure: true,
      cancellation: "non_refundable",
    });
    expect(says("Breakfast, non-refundable")).toEqual({
      meal: "breakfast",
      mealSure: true,
      cancellation: "non_refundable",
    });
    expect(says("Partially refundable", " ", true)).toEqual({
      meal: null,
      mealSure: true,
      cancellation: "partial_refund",
    });
    expect(says("Standard Rate")).toEqual({ meal: null, mealSure: true, cancellation: null });
  });

  it("reads the name behind a meal plan of none, which may mean not filled in", () => {
    expect(says("Breakfast included", "none").meal).toBe("breakfast");
    expect(says("Standard Rate", "None").meal).toBeNull();
  });

  it("is unclear where the fields and the name disagree, or a meal plan can't be read", () => {
    expect(says("Breakfast included", "room_only").meal).toBe("unclear");
    expect(says("Standard with dinner", "room_only").meal).toBe("unclear");
    expect(says("Non-refundable", null, true).cancellation).toBe("unclear");
    expect(says("Free cancellation", null, false).cancellation).toBe("unclear");
    // The plan's own unknown words count as much as the name's.
    expect(says("Standard Rate", "half_board_plus")).toMatchObject({
      meal: "half_board",
      mealSure: false,
    });
    for (const plan of ["Chef's table", "constructor", "Dinner included"])
      expect(says("Standard Rate", plan).meal).toBe("unclear");
  });
});

describe("VAY-2657 matching rules: suggestions by name", () => {
  const hotel = [
    { roomTypeId: "deluxe", name: "Deluxe Double" },
    { roomTypeId: "villa", name: "Garden Villa" },
    { roomTypeId: "suite", name: "Ocean Suite" },
  ];
  const suggest = (names: readonly string[], rooms = hotel, taken?: ReadonlySet<string>) =>
    Object.fromEntries(
      suggestRooms(
        names.map((name) => ({ externalRoomId: name, name })),
        rooms,
        taken,
      ),
    );

  it("suggests the clear best match, one to one, and nothing for an unlike name", () => {
    expect(suggest(["Deluxe Double Room", "Villa with Garden View", "Budget Single"])).toEqual({
      "Deluxe Double Room": "deluxe",
      "Villa with Garden View": "villa",
    });
  });

  it("never suggests a room whose name says something else", () => {
    const rooms = [
      { roomTypeId: "two", name: "Two-Bedroom Villa" },
      { roomTypeId: "garden", name: "Superior Double Room with Garden View" },
    ];
    expect(suggest(["One-Bedroom Villa", "Superior Double Room with Sea View"], rooms)).toEqual({});
  });

  it("leaves a tie unsuggested, gives a wanted room to the closer name, and skips chosen rooms", () => {
    expect(suggest(["Deluxe Double", "Deluxe Double Room"])).toEqual({});
    expect(suggest(["Ocean Suite", "Ocean Suite Balcony"])).toEqual({ "Ocean Suite": "suite" });
    expect(suggest(["Deluxe Double"], hotel, new Set(["deluxe"]))).toEqual({});
  });
});
