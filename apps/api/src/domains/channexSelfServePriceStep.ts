/**
 * VAY-2658 (self-serve part 4, screen 5): what the go-live check says about prices. Pure: it only judges what was
 * read before. The rule behind all of it: the check passes only when the send would go out, and whole.
 */
import type {
  ChannelManagerOta,
  SelfServeChannelProblem,
  SelfServeGoLiveBlocker,
  SelfServeGoLiveCheck,
  SelfServeLowestPrice,
} from "@vayada/domain-pms-channex";

import type { PricingPublicationFreshness } from "./pricingPublicationFreshness.js";
import type { SelfServeCheckResult } from "./channexSelfServeGoLiveCheck.js";

/** Booking.com takes nothing below it (its adapter in Channex: `min_price` 500, EUR). */
export const BOOKING_COM_MINIMUM_EUR = 5;

/** Reasons that publishing prices doesn't fix: ours to look at. */
const OURS = new Set([
  "property_timezone_unavailable",
  "rate_unavailable",
  "candidate_limit",
  "invalid_configuration",
]);

type Example = NonNullable<SelfServeGoLiveCheck["priceExample"]>;
export type SelfServePriceFindings = Readonly<{
  example: Omit<Example, "channelCurrency"> | null;
  lowest: SelfServeLowestPrice | null;
  skipped: readonly Readonly<{ roomTypeName: string; reason: string }>[];
}>;

export type SelfServePriceStep =
  | Readonly<{
      kind: "found";
      result: SelfServeCheckResult;
      blockers: readonly SelfServeGoLiveBlocker[];
    }>
  /** Try the step again: another change held the hotel's prices just now. */
  | Readonly<{ kind: "busy" }>
  /** Something only we can fix. `reasons` are fixed codes, for the log. */
  | Readonly<{ kind: "failed"; problem: SelfServeChannelProblem; reasons: readonly string[] }>;

export function selfServePriceStep(
  input: Readonly<{
    ota: ChannelManagerOta;
    /** Whether the published prices are still what the hotel has. Null: nothing is published. */
    freshness: PricingPublicationFreshness | null;
    findings: SelfServePriceFindings;
    /** Vayada rooms with a matched offer that Channex's rate no longer fits. */
    roomsWithChangedOffer: readonly string[];
    channelCurrency: string | null;
    /** One unit of the pricing currency in EUR; null without a rate. */
    toEur: number | null;
  }>,
): SelfServePriceStep {
  const { ota, freshness, findings, channelCurrency, toEur } = input;
  if (freshness && "error" in freshness)
    return freshness.error === "lock_timeout"
      ? { kind: "busy" }
      : { kind: "failed", problem: "prices_check_failed", reasons: [freshness.error] };
  const ours = findings.skipped.map(({ reason }) => reason).filter((reason) => OURS.has(reason));
  if (ours.length)
    return { kind: "failed", problem: "prices_check_failed", reasons: [...new Set(ours)] };

  // A changed room, term or payment setting that isn't published yet stops the whole hotel's send, also when it's
  // about a room that isn't matched. So it isn't one room's problem.
  const unpublished = !freshness || freshness.stale.length > 0;
  const notPublished = findings.skipped.some(({ reason }) => reason === "not_published");
  const roomsWithoutPrice =
    unpublished || notPublished
      ? []
      : [...new Set(findings.skipped.map(({ roomTypeName }) => roomTypeName))];
  const roomsWithChangedOffer = [...new Set(input.roomsWithChangedOffer)];

  const { lowest } = findings;
  const minimum = ota === "booking_com" && lowest !== null;
  const compared = minimum && toEur !== null && Number.isFinite(toEur) && toEur > 0;
  const below = compared && Number(lowest.price) * toEur < BOOKING_COM_MINIMUM_EUR;

  return {
    kind: "found",
    result: {
      priceExample: findings.example && { ...findings.example, channelCurrency },
      priceBelowMinimum: below ? lowest : null,
      lowestPriceUnchecked: minimum && !compared ? lowest : null,
      roomsWithoutPrice,
      roomsWithChangedOffer,
    },
    blockers: [
      ...(unpublished || findings.skipped.length ? (["prices_not_published"] as const) : []),
      ...(roomsWithChangedOffer.length ? (["offer_changed"] as const) : []),
      ...(below ? (["price_below_minimum"] as const) : []),
    ],
  };
}
