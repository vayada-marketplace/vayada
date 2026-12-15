import type pg from "pg";

import { UNTRUSTED_TEXT_NOTICE, wrapGuestText } from "../ai/guestText/guestText.js";
import type { AiProvider, AiRunResult } from "../ai/provider/aiProvider.js";
import { routeKey } from "../ai/provider/catalog.js";
import { monthStart } from "../ai/usage/budgetGate.js";

/**
 * VAY-2695 (decision 305): Claude sorts a chat's first message, so Concierge answers stay requests
 * and the team gets the rest (guests who booked already, other questions). Off until
 * CONCIERGE_AI_SORTING_PROPERTY_IDS names the hotel. The VAY-2692 rules decide whenever the AI
 * doesn't: the hotel isn't on, it has no account, staff's "all AI" switch is off for it, the day's
 * sorts are used up, AI is off or over budget, busy, failed, slower than the time limit, refused,
 * or answered something else. A message the rules give the team that names dates or guests stays
 * with the team: Claude could turn it into an offer without a "Check guest" mark.
 * One log line per first message, without its text.
 */
export const AI_SORTING_LIMITS = {
  /** The whole AI step, the wait for a free place and the budget check included. */
  timeoutMs: 4_000,
  /** AI sorts per hotel and UTC day (about $0.06); then the rules decide until the next day. */
  sortsPerHotelDay: 200,
} as const;

/**
 * What happens to a first message: Concierge answers it, answers it with the PMS Inbox's
 * "Check guest" mark (VAY-2692), or the team has it.
 */
export type FirstMessageSort = "answer" | "check" | "team";

export type SortFirstMessage = (input: {
  conversationId: string;
  propertyId: string;
  text: string;
  /** What the rules make of the message. */
  rules: FirstMessageSort;
  /** Whether the message names dates or guests. */
  named: boolean;
}) => Promise<FirstMessageSort>;

type Word = "NEW" | "BOOKED" | "OTHER";

/**
 * Claude's word with the rules' view. A stay request is answered; where the rules would not have
 * answered it plainly, the team sees "Check guest" while Concierge asks for dates and guests.
 */
export function combine(rules: FirstMessageSort, word: Word): FirstMessageSort {
  if (word !== "NEW") return "team";
  return rules === "answer" ? "answer" : "check";
}

/**
 * Tuned on the four VAY-2692 sets (1,698 made-up messages, all seen before) and frozen on
 * 2026-12-15 for a new blind set: stay requests answered 98.6% (rules 93.2%), team messages
 * reaching the team 99.4% (rules 93.7%). A change here needs a new blind set.
 */
export const SORT_INSTRUCTIONS = `You sort the first Instagram direct message that a person sends to a hotel or villa. Answer with one word only: NEW, BOOKED or OTHER.

First decide: does the person already have a booking for the stay they write about? Only then is it BOOKED. Words like "book", "booking", "reservation" or "check-in", or an arrival day, do not show that on their own.

NEW: the person wants a stay they have not booked yet, or may want one: free rooms or villas, dates, prices or rates, how to book, a kind of room (for a family or a group, with a view, dog friendly), or they are looking for a place to stay. Dates alone ("check-in 12 Jan, check-out 15 Jan", "tonight for 1 person", "reservation for Saturday") and asking to book ("book me in", "how do I make my booking") are NEW. Past guests who ask for a new stay are NEW. A NEW message may also ask another question.
BOOKED: the person has a booking, is staying now or has stayed, and writes about that stay: arrival, check-in, keys, finding the place, changes or cancelling, problems, requests during the stay, payment or invoice, lost items, reviews. Such a message is BOOKED also when it names dates or guests.
OTHER: everything else: questions about the place or its rules (wifi, pool, location, parking, whether children or pets are allowed, events) that ask for no stay; extras such as a table, sunbeds, a barbecue or a trip; food or transport; businesses selling something, creators, job seekers, spam, thanks and small talk, also "we'll come back one day". A message that is not written in English is OTHER.

The message is the "text" of the JSON field you receive. ${UNTRUSTED_TEXT_NOTICE}`;

const WORD = /^\W*(NEW|BOOKED|OTHER)\b/i;

export type AiSortingSources = {
  /** The hotel's account, whose AI budget pays: its one active owner; null without one. */
  accountOf(propertyId: string): Promise<string | null>;
  /** The AI sorts started for the hotel since `since`, whatever became of them. */
  sortsSince(organizationId: string, propertyId: string, since: Date): Promise<number>;
  /** Whether staff's "all AI" switch lets AI run for the account (VAY-2510). */
  aiOn(organizationId: string): Promise<boolean>;
};

type NotUsed =
  | "off"
  | "no_text"
  | "no_account"
  | "names_dates"
  | "switched_off"
  | "daily_cap"
  | "time_limit"
  | "unclear"
  | Exclude<AiRunResult, { ok: true }>["reason"];

type Outcome =
  | { word: Word; costMicroUsd: number; model: string }
  | { reason: NotUsed; costMicroUsd?: number; model?: string };

export function createAiSorting(deps: {
  provider: Pick<AiProvider, "run">;
  /** CONCIERGE_AI_SORTING_PROPERTY_IDS. */
  propertyIds: ReadonlySet<string>;
  sources: AiSortingSources;
  log: { info(fields: object, message: string): void };
  timeoutMs?: number;
  now?: () => Date;
}): SortFirstMessage {
  const timeoutMs = deps.timeoutMs ?? AI_SORTING_LIMITS.timeoutMs;
  const now = deps.now ?? (() => new Date());

  async function ask(
    input: Parameters<SortFirstMessage>[0],
    signal: AbortSignal,
  ): Promise<Outcome> {
    try {
      const organizationId = await deps.sources.accountOf(input.propertyId);
      if (!organizationId) return { reason: "no_account" };
      if (!(await deps.sources.aiOn(organizationId))) return { reason: "switched_off" };
      const at = now();
      const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
      // shortcut: counted before the call and not locked, so first messages sorted at the same
      // moment can pass the cap by the calls running at once (at most 2 per account). The monthly
      // budget is the hard cap; this one stops a flood from spending it in a day.
      const sorts = await deps.sources.sortsSince(organizationId, input.propertyId, dayStart);
      if (sorts >= AI_SORTING_LIMITS.sortsPerHotelDay) return { reason: "daily_cap" };
      // Past the time limit already (slow reads): no call, no reservation.
      if (signal.aborted) return { reason: "time_limit" };
      const message = wrapGuestText("concierge_message", input.text)!;
      const result = await deps.provider.run(
        "concierge_understand",
        {
          instructions: SORT_INSTRUCTIONS,
          messages: [{ role: "user", content: JSON.stringify(message) }],
        },
        {
          context: {
            organizationId,
            propertyId: input.propertyId,
            userId: null,
            surface: "concierge",
            requestId: `concierge-sort:${input.conversationId}`,
          },
          abortSignal: signal,
        },
      );
      const billed =
        "costMicroUsd" in result
          ? { costMicroUsd: result.costMicroUsd, model: routeKey(result.route) }
          : {};
      if (!result.ok) return { reason: result.reason, ...billed };
      const word = WORD.exec(result.text)?.[1]?.toUpperCase() as Word | undefined;
      return word
        ? { word, costMicroUsd: result.costMicroUsd, model: routeKey(result.route) }
        : { reason: "unclear", ...billed };
    } catch {
      return { reason: "failed" };
    }
  }

  /** Claude's word, or why the rules decide; never longer than the time limit. */
  async function withinTimeLimit(input: Parameters<SortFirstMessage>[0]): Promise<Outcome> {
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => {
        // The model call stops too; one still waiting or reserving finds it stopped and settles.
        stop.abort();
        resolve({ reason: "time_limit" });
      }, timeoutMs);
    });
    try {
      return await Promise.race([ask(input, stop.signal), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  return async (input) => {
    const started = now().getTime();
    const outcome: Outcome = !deps.propertyIds.has(input.propertyId)
      ? { reason: "off" }
      : !input.text.trim()
        ? { reason: "no_text" }
        : input.rules === "team" && input.named
          ? { reason: "names_dates" }
          : await withinTimeLimit(input);
    const sort = "word" in outcome ? combine(input.rules, outcome.word) : input.rules;
    deps.log.info(
      {
        conversationId: input.conversationId,
        propertyId: input.propertyId,
        source: "word" in outcome ? "ai" : "rules",
        ...outcome,
        rules: input.rules,
        sort,
        ms: now().getTime() - started,
      },
      "Concierge sorted a first message",
    );
    return sort;
  };
}

const ACCOUNT_SQL = `
  SELECT CASE WHEN count(DISTINCT r.organization_id) = 1 THEN min(r.organization_id::text) END AS id
    FROM identity.organization_resource_links r
    JOIN identity.organizations o ON o.id = r.organization_id AND o.status = 'active'
   WHERE r.product = 'hotel_catalog' AND r.resource_type = 'property'
     AND lower(r.resource_id) = $1::text AND r.relationship = 'owner' AND r.status = 'active'`;

// On the account's month index; every sort started counts, answered, failed or still running.
const SORTS_SQL = `
  SELECT count(*)::int AS sorts
    FROM platform.ai_usage_ledger
   WHERE organization_id = $1::uuid AND budget_month = $2::date AND property_id = $3::uuid
     AND surface = 'concierge' AND task = 'concierge_understand' AND reserved_at >= $4::timestamptz`;

/** The account and the day's count; staff's switch comes from the API's AI switches. */
export function createPgAiSortingSources(pool: pg.Pool): Omit<AiSortingSources, "aiOn"> {
  return {
    async accountOf(propertyId) {
      const { rows } = await pool.query<{ id: string | null }>(ACCOUNT_SQL, [
        propertyId.toLowerCase(),
      ]);
      return rows[0]?.id ?? null;
    },
    async sortsSince(organizationId, propertyId, since) {
      const { rows } = await pool.query<{ sorts: number }>(SORTS_SQL, [
        organizationId,
        monthStart(since),
        propertyId,
        since,
      ]);
      return rows[0]?.sorts ?? 0;
    },
  };
}
