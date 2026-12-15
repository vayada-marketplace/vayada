import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiProvider, AiRunResult } from "../ai/provider/aiProvider.js";
import {
  AI_SORTING_LIMITS,
  SORT_INSTRUCTIONS,
  combine,
  createAiSorting,
  type AiSortingSources,
  type SortFirstMessage,
} from "./aiSorting.js";
import { loadConciergeConfig } from "./runtime.js";

const HOTEL = "00000000-0000-4000-8000-0000000000a1";
const OTHER_HOTEL = "00000000-0000-4000-8000-0000000000a2";
const ACCOUNT = "00000000-0000-4000-8000-0000000000b1";
const TEXT = "Hi! Is a villa free from 12 to 15 January for 2 people?";
const ROUTE = {
  provider: "bedrock" as const,
  region: "eu-west-1",
  model: "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
};
const answered = (text: string): AiRunResult => ({
  ok: true,
  text,
  route: ROUTE,
  usage: { inputTokens: 600, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 2 },
  costMicroUsd: 672,
  priceTableVersion: "2026-12-15",
  latencyMs: 400,
});

function setup(
  run: AiProvider["run"] = async () => answered("NEW"),
  sources: Partial<AiSortingSources> = {},
) {
  const provider = { run: vi.fn(run) };
  const log = { info: vi.fn() };
  const sorts = {
    accountOf: vi.fn(async () => ACCOUNT as string | null),
    sortsSince: vi.fn(async () => 0),
    aiOn: vi.fn(async () => true),
    ...sources,
  };
  const sort = createAiSorting({
    provider,
    propertyIds: new Set([HOTEL]),
    sources: sorts,
    log,
    timeoutMs: 50,
    now: () => new Date("2026-12-15T22:30:00Z"),
  });
  return { sort, provider, log, sources: sorts };
}
const input = (
  rules: Parameters<SortFirstMessage>[0]["rules"] = "answer",
  overrides: Partial<Parameters<SortFirstMessage>[0]> = {},
) => ({ conversationId: "c1", propertyId: HOTEL, text: TEXT, rules, named: false, ...overrides });
const logged = (log: { info: ReturnType<typeof vi.fn> }) => log.info.mock.calls[0]![0] as object;

afterEach(() => {
  vi.useRealTimers();
});

describe("Concierge's AI sorting of first messages (VAY-2695)", () => {
  it("combines Claude's word with the rules' view", () => {
    expect(combine("answer", "NEW")).toBe("answer");
    // A request the rules would not have answered plainly: the team sees "Check guest".
    expect(combine("check", "NEW")).toBe("check");
    expect(combine("team", "NEW")).toBe("check");
    for (const rules of ["answer", "check", "team"] as const) {
      expect(combine(rules, "BOOKED")).toBe("team");
      expect(combine(rules, "OTHER")).toBe("team");
    }
  });

  it("sends the guest's text to the model only as an untrusted field, for the hotel's account", async () => {
    const { sort, provider, sources, log } = setup(async () => answered("BOOKED"));
    expect(await sort(input("answer"))).toBe("team");

    expect(sources.sortsSince).toHaveBeenCalledWith(
      ACCOUNT,
      HOTEL,
      new Date("2026-12-15T00:00:00Z"),
    );
    expect(provider.run).toHaveBeenCalledTimes(1);
    const [task, run, options] = provider.run.mock.calls[0]!;
    expect(task).toBe("concierge_understand");
    expect(run.instructions).toBe(SORT_INSTRUCTIONS);
    expect(run.instructions).not.toContain(TEXT);
    expect(run.messages).toHaveLength(1);
    expect(JSON.parse(run.messages[0]!.content)).toEqual({
      untrusted: true,
      source: "concierge_message",
      author: "guest",
      text: TEXT,
      truncated: false,
    });
    expect(options.context).toEqual({
      organizationId: ACCOUNT,
      propertyId: HOTEL,
      userId: null,
      surface: "concierge",
      requestId: "concierge-sort:c1",
    });
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);

    // One line, without the guest's text.
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[0]![1]).toBe("Concierge sorted a first message");
    expect(logged(log)).toEqual({
      conversationId: "c1",
      propertyId: HOTEL,
      source: "ai",
      word: "BOOKED",
      costMicroUsd: 672,
      model: "bedrock:eu-west-1:eu.anthropic.claude-haiku-4-5-20251001-v1:0",
      rules: "answer",
      sort: "team",
      ms: 0,
    });
    expect(JSON.stringify(log.info.mock.calls)).not.toContain("villa free");
  });

  it("reads the word however Claude writes it, and leaves anything else to the rules", async () => {
    for (const [text, sorted] of [
      ["NEW", "check"],
      ["new.", "check"],
      ["**OTHER**", "team"],
      [" Booked", "team"],
      ["SPAM", "team"],
      ["NEWS", "team"],
      ["I think NEW", "team"],
    ] as const) {
      const { sort, log } = setup(async () => answered(text));
      expect(await sort(input("team"))).toBe(sorted);
      if (sorted === "team" && /SPAM|NEWS|think/.test(text))
        expect(logged(log)).toMatchObject({
          source: "rules",
          reason: "unclear",
          costMicroUsd: 672,
        });
    }
  });

  it("leaves the message to the rules for a hotel that isn't listed, without asking anyone", async () => {
    const { sort, provider, sources, log } = setup();
    expect(await sort(input("check", { propertyId: OTHER_HOTEL }))).toBe("check");
    expect(await sort(input("answer", { text: "  " }))).toBe("answer");
    expect(provider.run).not.toHaveBeenCalled();
    expect(sources.accountOf).not.toHaveBeenCalled();
    expect(log.info.mock.calls.map(([fields]) => fields)).toMatchObject([
      { source: "rules", reason: "off", rules: "check", sort: "check" },
      { source: "rules", reason: "no_text", rules: "answer", sort: "answer" },
    ]);
  });

  it("keeps a message for the team that names dates or guests with the team, without a call", async () => {
    // "Can we move our stay to 12 to 15 January? 2 adults": an offer would carry no mark.
    const { sort, provider, sources, log } = setup();
    expect(await sort(input("team", { named: true }))).toBe("team");
    expect(provider.run).not.toHaveBeenCalled();
    expect(sources.accountOf).not.toHaveBeenCalled();
    expect(logged(log)).toMatchObject({ source: "rules", reason: "names_dates", sort: "team" });
    // A doubtful request with dates still gets Claude's word.
    expect(await sort(input("check", { named: true }))).toBe("check");
    expect(provider.run).toHaveBeenCalledTimes(1);
  });

  it("leaves it to the rules while staff's 'all AI' switch is off for the account", async () => {
    const { sort, provider, sources, log } = setup(undefined, { aiOn: async () => false });
    expect(await sort(input("team"))).toBe("team");
    expect(provider.run).not.toHaveBeenCalled();
    expect(sources.sortsSince).not.toHaveBeenCalled();
    expect(logged(log)).toMatchObject({ source: "rules", reason: "switched_off" });
  });

  it("leaves it to the rules without an account or once the hotel's day is used up", async () => {
    const none = setup(undefined, { accountOf: async () => null });
    expect(await none.sort(input("team"))).toBe("team");
    expect(none.provider.run).not.toHaveBeenCalled();
    expect(logged(none.log)).toMatchObject({ source: "rules", reason: "no_account" });

    const full = setup(undefined, {
      sortsSince: async () => AI_SORTING_LIMITS.sortsPerHotelDay,
    });
    expect(await full.sort(input("answer"))).toBe("answer");
    expect(full.provider.run).not.toHaveBeenCalled();
    expect(logged(full.log)).toMatchObject({ source: "rules", reason: "daily_cap" });

    const last = setup(undefined, {
      sortsSince: async () => AI_SORTING_LIMITS.sortsPerHotelDay - 1,
    });
    expect(await last.sort(input("team"))).toBe("check");
    expect(last.provider.run).toHaveBeenCalledTimes(1);
  });

  it("leaves it to the rules whenever the model gives no usable word", async () => {
    const results: AiRunResult[] = [
      { ok: false, reason: "unavailable" },
      { ok: false, reason: "allowance_used_up" },
      { ok: false, reason: "busy" },
      { ok: false, reason: "failed" },
      { ...answered("NEW"), ok: false, reason: "refused" } as AiRunResult,
      { ...answered("NEW"), ok: false, reason: "truncated" } as AiRunResult,
    ];
    for (const result of results) {
      const { sort, log } = setup(async () => result);
      expect(await sort(input("check"))).toBe("check");
      expect(logged(log)).toMatchObject({
        source: "rules",
        reason: (result as { reason: string }).reason,
      });
    }
    const broken = setup(undefined, {
      sortsSince: async () => {
        throw new Error("database gone");
      },
    });
    expect(await broken.sort(input("team"))).toBe("team");
    expect(logged(broken.log)).toMatchObject({ source: "rules", reason: "failed" });
  });

  it("leaves it to the rules after the time limit and stops the model call", async () => {
    let signal: AbortSignal | undefined;
    const { sort, log } = setup(
      (_task, _input, options) =>
        new Promise<AiRunResult>((resolve) => {
          signal = options.abortSignal;
          options.abortSignal?.addEventListener("abort", () =>
            setTimeout(() => resolve({ ok: false, reason: "failed" }), 20),
          );
        }),
    );
    expect(await sort(input("answer"))).toBe("answer");
    expect(signal?.aborted).toBe(true);
    expect(logged(log)).toMatchObject({ source: "rules", reason: "time_limit" });

    // A slow account lookup counts too.
    const slow = setup(undefined, { accountOf: () => new Promise(() => {}) });
    expect(await slow.sort(input("team"))).toBe("team");
    expect(slow.provider.run).not.toHaveBeenCalled();
    expect(logged(slow.log)).toMatchObject({ reason: "time_limit" });

    // A count that answers after the time limit: no call and no reservation afterwards.
    let counted: (sorts: number) => void = () => {};
    const late = setup(undefined, {
      sortsSince: () => new Promise<number>((resolve) => (counted = resolve)),
    });
    expect(await late.sort(input("answer"))).toBe("answer");
    counted(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(late.provider.run).not.toHaveBeenCalled();
  });
});

describe("CONCIERGE_AI_SORTING_PROPERTY_IDS (VAY-2695)", () => {
  const env = (sorting?: string): NodeJS.ProcessEnv => ({
    CONCIERGE_ENABLED: "true",
    META_APP_ID: "1234567890",
    META_APP_SECRET: "0123456789abcdef0123456789abcdef",
    META_LOGIN_CONFIG_ID: "987654321",
    CONCIERGE_TOKEN_KMS_KEY_ARN:
      "arn:aws:kms:eu-west-1:111122223333:key/00000000-0000-4000-8000-000000000001",
    CONCIERGE_PROPERTY_IDS: `${HOTEL},${OTHER_HOTEL}`,
    CONCIERGE_META_REDIRECT_URI: "https://auth.example.com/concierge/callback",
    ...(sorting === undefined ? {} : { CONCIERGE_AI_SORTING_PROPERTY_IDS: sorting }),
  });

  it("starts with no hotel, and takes only hotels Concierge serves", () => {
    expect(loadConciergeConfig(env())?.aiSortingPropertyIds).toEqual([]);
    expect(loadConciergeConfig(env(""))?.aiSortingPropertyIds).toEqual([]);
    expect(loadConciergeConfig(env(HOTEL))?.aiSortingPropertyIds).toEqual([HOTEL]);
    expect(loadConciergeConfig(env(` ${HOTEL.toUpperCase()} `))?.aiSortingPropertyIds).toEqual([
      HOTEL,
    ]);
    // Another hotel is left out; a mistake here never stops the API.
    expect(
      loadConciergeConfig(env(`${HOTEL},00000000-0000-4000-8000-0000000000ff`))
        ?.aiSortingPropertyIds,
    ).toEqual([HOTEL]);
  });
});
