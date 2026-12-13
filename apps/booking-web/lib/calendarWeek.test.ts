import { expect, it } from "vitest";
import { daysBeforeMonth, weekdayNames } from "./calendarWeek";

// Monday, 1 March 2027 and Sunday, 1 August 2027: the column each one stands in.
it.each([
  ["en", "SU MO TU WE TH FR SA", 1, 0],
  ["de", "MO DI MI DO FR SA SO", 0, 6],
  ["es", "LU MA MI JU VI SÁ DO", 0, 6],
  ["fr", "LU MA ME JE VE SA DI", 0, 6],
  ["id", "MIN SEN SEL RAB KAM JUM SAB", 1, 0],
])("orders the week as %s reads it (VAY-2678)", (locale, days, monday, sunday) => {
  expect(weekdayNames(locale).join(" ")).toBe(days);
  expect(daysBeforeMonth(locale, 2027, 2)).toBe(monday);
  expect(daysBeforeMonth(locale, 2027, 7)).toBe(sunday);
});

// Dutch pages show the English words for now.
it("reads any other language's week as English", () => {
  expect(weekdayNames("nl")).toEqual(weekdayNames("en"));
  expect(daysBeforeMonth("nl", 2027, 2)).toBe(1);
});
