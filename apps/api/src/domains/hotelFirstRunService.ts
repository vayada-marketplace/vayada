import { narrowingAllowsChange, type AuthorityNarrowing } from "@vayada/backend-auth";
import { FIRST_RUN_DEFAULT_FREE_CANCELLATION_DAYS } from "@vayada/domain-booking";

import { runFirstRunCalendar, type HotelFirstRunCalendarPorts } from "./hotelFirstRunCalendar.js";
import type { HotelFirstRunSetupProgress } from "./hotelFirstRunFacts.js";
import {
  runFirstRunGuestRules,
  type HotelFirstRunGuestRulesPorts,
} from "./hotelFirstRunGuestRules.js";
import { runFirstRunPlan, type HotelFirstRunPlanPorts } from "./hotelFirstRunPlan.js";
import { runFirstRunPricing, type HotelFirstRunPricingPorts } from "./hotelFirstRunPricing.js";
import {
  hotelFirstRunState,
  type HotelFirstRunFacts,
  type HotelFirstRunState,
  type HotelFirstRunStepId,
} from "./hotelFirstRunState.js";
import {
  runFirstRunCurrency,
  runFirstRunPayments,
  type HotelFirstRunActor,
  type HotelFirstRunSetupPorts,
} from "./hotelFirstRunSteps.js";

/**
 * VAY-2247: the server's first run, for Booking Admin's four-step setup (VAY-2451). The setup makes its room
 * type itself under the first run's draft id (or skips it) and asks for no price or plan; the first run saves
 * every default the hotel needs to go live: the currency, paying at the property, the placeholder price for
 * the setup's room type, the calendar once there is a room type, the guest rules and the Commission plan. It
 * resumes where it stopped. Steps run in order and stop at the first one that fails, so later steps never run
 * on top of a half-written earlier one. Concurrent runs for the same property are refused.
 *
 * The 7-step setup's request (room types, prices, the taxes tick and a plan) is gone since the four-step
 * setup replaced it; hotels it set up keep what it saved.
 */

export type HotelFirstRunRequest = Readonly<{
  /** Online card comes later (VAY-2205): the first run only sets up paying at the property. */
  guestPayment: "pay_at_property";
}>;

/** The state facts plus what the steps need to write: the first run's room types and the hotel's language. */
export type HotelFirstRunWriteFacts = HotelFirstRunFacts &
  Readonly<{ firstRunRoomTypeIds: readonly string[]; language: string | null }>;

export type HotelFirstRunPorts = HotelFirstRunSetupPorts &
  HotelFirstRunPricingPorts &
  HotelFirstRunCalendarPorts &
  HotelFirstRunGuestRulesPorts &
  HotelFirstRunPlanPorts &
  Readonly<{
    facts: {
      read(actor: HotelFirstRunActor): Promise<HotelFirstRunWriteFacts>;
      readSetupProgress(actor: HotelFirstRunActor): Promise<HotelFirstRunSetupProgress>;
      isLive(actor: HotelFirstRunActor): Promise<boolean>;
    };
    /** The same facts without locks, for showing the state (VAY-2687); `facts` without it. */
    stateFacts?: { read(actor: HotelFirstRunActor): Promise<HotelFirstRunFacts> };
    /** Runs `work` while holding the property's first-run lock, or returns "busy" when another run holds it. */
    lock: { withPropertyLock<T>(propertyId: string, work: () => Promise<T>): Promise<T | "busy"> };
    /** Makes the hotel live once its profile is complete (VAY-2247 1.5); a live hotel stays live. */
    activation: {
      activateWhenComplete(
        actor: HotelFirstRunActor,
      ): Promise<Readonly<{ ok: true; activated: boolean } | { ok: false; code: string }>>;
    };
  }>;

export type HotelFirstRunResult =
  | Readonly<{
      ok: true;
      state: HotelFirstRunState;
      ran: readonly HotelFirstRunStepId[];
    }>
  | Readonly<{
      ok: false;
      code: string;
      step: HotelFirstRunStepId | null;
      state: HotelFirstRunState | null;
      ran: readonly HotelFirstRunStepId[];
    }>;

/** VAY-2729: the first run's calendar step on its own; `opened` is false when a calendar exists. */
export type HotelFirstRunCalendarResult =
  | Readonly<{ ok: true; opened: boolean }>
  | Readonly<{ ok: false; code: string }>;

export function createHotelFirstRunService(ports: HotelFirstRunPorts) {
  return {
    async read(actor: HotelFirstRunActor): Promise<HotelFirstRunState> {
      return hotelFirstRunState(await (ports.stateFacts ?? ports.facts).read(actor));
    },

    /** The light read the setup checklist uses on every dashboard load (VAY-2247 incident). */
    readSetupProgress(actor: HotelFirstRunActor): Promise<HotelFirstRunSetupProgress> {
      return ports.facts.readSetupProgress(actor);
    },

    async run(
      actor: HotelFirstRunActor,
      // Only `{ guestPayment: "pay_at_property" }`: nothing in it changes what the steps do.
      _request: HotelFirstRunRequest,
    ): Promise<HotelFirstRunResult> {
      const result = await ports.lock.withPropertyLock(actor.propertyId, () =>
        runSteps(ports, actor),
      );
      return result === "busy"
        ? Object.freeze({
            ok: false,
            code: "first_run_in_progress",
            step: null,
            state: null,
            ran: [],
          })
        : result;
    },

    /**
     * VAY-2729 (AI onboarding, VAY-2721): opens the calendar all year with the first run's own
     * defaults (its calendar step), for a hotel that got its rooms after its first run (that run
     * skipped the calendar: no room type yet). A current calendar keeps its settings and only gets
     * its next 365 days prepared when they aren't (`opened: false` when nothing was written); one
     * behind the rooms is followed by the room change itself.
     */
    async openCalendar(
      actor: HotelFirstRunActor,
      authorityNarrowing: AuthorityNarrowing | null,
    ): Promise<HotelFirstRunCalendarResult> {
      // An AI request's limits (VAY-2522): the calendar writes check the person's rights again,
      // not these, and touch only this property.
      if (!narrowingAllowsChange(authorityNarrowing, actor.propertyId)) {
        return Object.freeze({ ok: false, code: "setup_scope_unavailable" });
      }
      const result = await ports.lock.withPropertyLock(
        actor.propertyId,
        async (): Promise<HotelFirstRunCalendarResult> => {
          // A live hotel's calendar is changed in the PMS (VAY-2582).
          if (await ports.facts.isLive(actor)) {
            return Object.freeze({ ok: false, code: "hotel_already_live" });
          }
          // A calendar behind the rooms is the room change's to follow (it keeps its settings);
          // a current one whose next 365 days aren't prepared yet (a try that stopped there)
          // gets them below.
          const current = await ports.calendarRead.getCurrentOperatingCalendarConfiguration(
            actor.propertyId,
          );
          if (current?.sourceStatus === "stale") {
            return Object.freeze({ ok: true, opened: false });
          }
          const facts = await ports.facts.read(actor);
          if (facts.roomTypes.length === 0) {
            return Object.freeze({ ok: false, code: "room_type_required" });
          }
          const outcome = await runFirstRunCalendar(ports, actor, {
            propertyProfileRevision: facts.profile?.revision ?? 0,
            timezone: facts.profile?.timezone ?? null,
            roomTypes: facts.roomTypes.map((room) => ({
              roomTypeId: room.roomTypeId,
              expectedRoomFactsRevision: room.roomFactsRevision,
              expectedRoomUnitsRevision: room.roomUnitsRevision,
              activeUnitCount: room.activeUnitCount,
            })),
            inventoryPrepared: facts.calendar.inventoryPrepared,
          });
          return outcome.ok
            ? Object.freeze({ ok: true, opened: outcome.wrote })
            : Object.freeze({ ok: false, code: outcome.code });
        },
      );
      return result === "busy"
        ? Object.freeze({ ok: false, code: "first_run_in_progress" })
        : result;
    },
  };
}

async function runSteps(
  ports: HotelFirstRunPorts,
  actor: HotelFirstRunActor,
): Promise<HotelFirstRunResult> {
  const ran: HotelFirstRunStepId[] = [];
  // VAY-2582: a live hotel is past setup. Its payments, prices, calendar, rules and plan are changed in
  // Settings; the first run's defaults would overwrite them (Aether, 2026-11-21).
  if (await ports.facts.isLive(actor)) {
    return Object.freeze({
      ok: false,
      code: "hotel_already_live",
      step: null,
      state: hotelFirstRunState(await ports.facts.read(actor)),
      ran,
    });
  }
  const steps: ReadonlyArray<
    [HotelFirstRunStepId, (facts: HotelFirstRunWriteFacts) => ReturnType<typeof runFirstRunPlan>]
  > = [
    ["currency", (facts) => runFirstRunCurrency(ports, actor, facts.profile?.countryCode ?? null)],
    ["payments", () => runFirstRunPayments(ports, actor)],
    [
      "pricing",
      async (facts) => {
        // The owner's own rooms (no first-run room types) are priced by the owner, not by the first run.
        if (!facts.currency || facts.firstRunRoomTypeIds.length === 0)
          return Object.freeze({ ok: true as const, wrote: false });
        return priceWithPlaceholder(ports, actor, facts);
      },
    ],
    [
      "calendar",
      async (facts) => {
        // A calendar needs a room type (VAY-2451: the room is optional); a later run opens it.
        if (facts.roomTypes.length === 0) return Object.freeze({ ok: true as const, wrote: false });
        return runFirstRunCalendar(ports, actor, {
          propertyProfileRevision: facts.profile?.revision ?? 0,
          timezone: facts.profile?.timezone ?? null,
          roomTypes: facts.roomTypes.map((room) => ({
            roomTypeId: room.roomTypeId,
            expectedRoomFactsRevision: room.roomFactsRevision,
            expectedRoomUnitsRevision: room.roomUnitsRevision,
            activeUnitCount: room.activeUnitCount,
          })),
          inventoryPrepared: facts.calendar.inventoryPrepared,
        });
      },
    ],
    [
      "guest_rules",
      (facts) =>
        runFirstRunGuestRules(ports, actor, {
          language: facts.language,
          hasCity: Boolean(facts.profile?.city),
          localityPublic: facts.profile?.localityPublic ?? false,
        }),
    ],
    ["plan", () => runFirstRunPlan(ports, actor)],
  ];

  for (const [step, run] of steps) {
    const facts = await ports.facts.read(actor);
    const outcome = await run(facts);
    if (!outcome.ok) {
      return Object.freeze({
        ok: false,
        code: outcome.code,
        step,
        state: hotelFirstRunState(await ports.facts.read(actor)),
        ran,
      });
    }
    if (outcome.wrote) ran.push(step);
  }
  // VAY-2247 1.5: everything is saved, so the hotel goes live (its profile is complete with its basics);
  // a later run finds it live already. Publishing still waits for the owner on Go live.
  const activation = await ports.activation.activateWhenComplete(actor);
  if (!activation.ok) {
    return Object.freeze({
      ok: false,
      code: activation.code,
      step: null,
      state: hotelFirstRunState(await ports.facts.read(actor)),
      ran,
    });
  }
  return Object.freeze({
    ok: true,
    state: hotelFirstRunState(await ports.facts.read(actor)),
    ran,
  });
}

/**
 * VAY-2451: the placeholder price for each room type the setup made under the first run's draft ids, sized
 * to the room type's own occupancy. A room type that has prices already keeps them.
 */
async function priceWithPlaceholder(
  ports: HotelFirstRunPorts,
  actor: HotelFirstRunActor,
  facts: HotelFirstRunWriteFacts,
): Promise<Readonly<{ ok: true; wrote: boolean }> | Readonly<{ ok: false; code: string }>> {
  const occupancies = new Map(
    (await ports.roomRead.listRoomTypeFacts(actor.propertyId)).map((room) => [
      room.roomTypeId,
      room.facts.occupancy,
    ]),
  );
  let wrote = false;
  for (const roomTypeId of facts.firstRunRoomTypeIds) {
    const occupancy = occupancies.get(roomTypeId);
    if (!occupancy || !facts.currency) continue;
    const outcome = await runFirstRunPricing(ports, actor, {
      roomTypeId,
      capacity: {
        total: occupancy.maxGuests,
        adults: occupancy.maxAdults,
        children: occupancy.maxChildren,
      },
      currency: facts.currency.code,
      freeCancellationDays: FIRST_RUN_DEFAULT_FREE_CANCELLATION_DAYS,
    });
    if (!outcome.ok) return outcome;
    wrote ||= outcome.wrote;
  }
  return Object.freeze({ ok: true, wrote });
}
