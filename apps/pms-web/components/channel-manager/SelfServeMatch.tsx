"use client";

import { ArrowLeftIcon, ArrowPathIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import {
  selfServeGuestWarning,
  selfServePlaceRates,
  type ChannelManagerOta,
  type SelfServeMatchingRefusal,
  type SelfServeMatchingRefusalBody,
} from "@vayada/domain-pms-channex";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { offerName } from "@/components/pricing/stepPricing";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeChannelRoom,
  SelfServeMatching,
  SelfServeMatchingUpdate,
  SelfServeRoomMatch,
  SelfServeVayadaRoom,
} from "@/services/channelManager/selfServe";

import {
  K,
  Panel,
  Stepper,
  channelErrorKey,
  primaryButton,
  secondaryButton,
} from "./selfServeParts";

/** Reads and saves one channel's matches, and has the channel's rooms read again; the page reads the
 * channels after a save or a refresh. */
export type MatchActions = {
  getMatching: (ota: ChannelManagerOta, signal?: AbortSignal) => Promise<SelfServeMatching>;
  saveMatching: (
    ota: ChannelManagerOta,
    update: SelfServeMatchingUpdate,
  ) => Promise<SelfServeMatching>;
  refreshMatching: (ota: ChannelManagerOta) => Promise<SelfServeMatching>;
};

// The matching update's own refusals (typed against the contract); channel_busy and the common codes are
// worded as for every channel press.
const MATCHING_REFUSALS: Record<Exclude<SelfServeMatchingRefusal, "channel_busy">, true> = {
  not_connected: true,
  matches_incomplete: true,
  no_rate_placed: true,
  room_not_sellable: true,
  guest_warning_unconfirmed: true,
  meals_unconfirmed: true,
  markup_invalid: true,
  channel_rooms_changed: true,
};

// Refusals about the rooms: the screen may show rooms or numbers that changed elsewhere, so it reads them
// again (keeping the owner's edits) and the refused rows stay marked.
const ROOM_REFUSALS: ReadonlySet<string> = new Set<SelfServeMatchingRefusal>([
  "matches_incomplete",
  "no_rate_placed",
  "room_not_sellable",
  "guest_warning_unconfirmed",
  "meals_unconfirmed",
  "channel_rooms_changed",
]);

/** The channel rooms a refused save names (the room codes name them), or none. */
export function refusedRooms(error: unknown): readonly string[] {
  if (!(error instanceof ApiErrorResponse) || error.status !== 409) return [];
  const ids = (error.data as Partial<SelfServeMatchingRefusalBody> | undefined)?.externalRoomIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** The message key for a save the API refused, or that didn't arrive. */
export function matchingErrorKey(error: unknown): string {
  const code =
    error instanceof ApiErrorResponse && error.status === 409
      ? (error.data as { code?: unknown } | undefined)?.code
      : undefined;
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(MATCHING_REFUSALS, code))
    return `${K}.match.refusal.${code}`;
  return channelErrorKey(error);
}

type RateLine = { key: string; text: string };

const rateName = (room: SelfServeChannelRoom, externalRateId: string) =>
  room.rates.find((rate) => rate.externalRateId === externalRateId)?.name ?? externalRateId;

/** A choice for a channel room: a vayada room type id, "Don't sell" (null), or not decided yet. */
type Choice = string | null | undefined;
const DONT_SELL = "__dont_sell__";

/**
 * The choice as the API has it: the vayada room (saved, or suggested by name before the first save), "Don't
 * sell" (null once the owner saved it), or not chosen yet (null and not decided), which reads "Choose a room".
 */
export function savedChoice(match: SelfServeRoomMatch | undefined): Choice {
  if (!match) return undefined;
  if (match.roomTypeId) return match.roomTypeId;
  return match.decided ? null : undefined;
}

/** "A", "A and B", "A, B and C" in the page's language, each name in that language's quote marks. */
function listText(items: readonly string[], locale: string): string {
  const quoted = items.map((item) => (locale.startsWith("de") ? `„${item}“` : `“${item}”`));
  try {
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(quoted);
  } catch {
    return quoted.join(", ");
  }
}

/** What the owner has typed and picked; kept across a re-read of the rooms. */
type Edits = {
  choices: Record<string, Choice>;
  confirms: Record<string, boolean>;
  markup: string;
};

/**
 * The screen's edits for an answer from the API. With `kept` (a re-read while the owner edits), a room the
 * owner changed keeps its choice if the channel still has the room (a chosen room that is no longer offered
 * goes back to "Choose a room"), and a typed markup stays; rooms the owner didn't touch take the API's
 * answer. The owner's answer to a guest note stays while the room and both guest counts are the ones it was
 * given on; otherwise the API's own confirmation of the saved room counts.
 */
export function editsFor(
  next: SelfServeMatching,
  kept?: { edits: Edits; from: SelfServeMatching },
): Edits {
  const choices: Record<string, Choice> = {};
  const confirms: Record<string, boolean> = {};
  const offered = (choice: Choice) =>
    typeof choice !== "string" || next.vayadaRooms.some((vayada) => vayada.roomTypeId === choice);
  for (const room of next.channelRooms) {
    const id = room.externalRoomId;
    const match = next.matches.find((item) => item.externalRoomId === id);
    const before = kept?.from.matches.find((item) => item.externalRoomId === id);
    const touched =
      kept !== undefined &&
      Object.prototype.hasOwnProperty.call(kept.edits.choices, id) &&
      kept.edits.choices[id] !== savedChoice(before);
    choices[id] = touched
      ? offered(kept.edits.choices[id])
        ? kept.edits.choices[id]
        : undefined
      : savedChoice(match);
    const sameCounts =
      kept !== undefined &&
      kept.edits.choices[id] === choices[id] &&
      guestsOf(kept.from, id, choices[id]) === guestsOf(next, id, choices[id]);
    confirms[id] = sameCounts
      ? kept.edits.confirms[id] === true
      : choices[id] === savedChoice(match) && Boolean(match?.guestWarningConfirmed);
  }
  const typed =
    kept !== undefined && markupValue(kept.edits.markup) !== markupValue(kept.from.markupPercent);
  return { choices, confirms, markup: typed ? kept.edits.markup : next.markupPercent };
}

/** Both guest counts of a match, as one value to compare. */
const guestsOf = (matching: SelfServeMatching, externalRoomId: string, choice: Choice) =>
  [
    matching.channelRooms.find((room) => room.externalRoomId === externalRoomId)?.maxGuests,
    matching.vayadaRooms.find((room) => room.roomTypeId === choice)?.maxGuests,
  ].join("/");

/** A markup as the API takes it ("0", "15", "12.5"): 0 to 100, at most two decimals; a comma is a point. */
export function markupValue(input: string): string | null {
  const value = input.trim().replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  return Number(value) <= 100 ? String(Number(value)) : null;
}

/**
 * Screen 4: each Booking.com room or Airbnb listing sells one vayada room, or isn't sold. The channel's
 * rates are placed on the room's published offers by the API's own rule, shown read-only as soon as a room
 * is picked; where a rate doesn't say what meals it includes, the owner confirms. One markup per channel,
 * 0 % by default. Nothing reaches Channex on save: the matches go there in the go-live check.
 */
export function MatchRooms({
  ota,
  owner,
  actions,
  onBack,
  onGoLive,
  stepper = true,
}: {
  ota: ChannelManagerOta;
  owner: boolean;
  actions: MatchActions;
  onBack: () => void;
  /** Opens screen 5 once every room is saved. */
  onGoLive?: () => void;
  /** The steps above the screen; a channel that has sold opens it from screen 6, without them. */
  stepper?: boolean;
}) {
  const { t, locale } = useTranslation();
  // An Airbnb listing has one price, without a name of its own: the API's is English.
  const shownRate = (room: SelfServeChannelRoom, externalRateId: string) =>
    ota === "airbnb" ? t(`${K}.match.markup.label.airbnb`) : rateName(room, externalRateId);
  const markupId = useId();
  const channelName = t(
    `channelManager.channels.${ota === "booking_com" ? "bookingCom" : "airbnb"}`,
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const saveErrorId = useId();
  const mealsId = useId();
  const mealsHintId = useId();
  const reasonId = useId();
  // The API's answer and the owner's edits on it, together, so an answer merges with the edits it finds.
  const [view, setView] = useState<{ matching: SelfServeMatching | null; edits: Edits }>({
    matching: null,
    edits: { choices: {}, confirms: {}, markup: "0" },
  });
  const { matching, edits } = view;
  const { choices, confirms, markup } = edits;
  const setEdits = (update: (current: Edits) => Edits) =>
    setView((current) => ({ ...current, edits: update(current.edits) }));
  const [loadFailed, setLoadFailed] = useState(false);
  // A re-read on its way: the fields wait for it, like for a save.
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  // "Read the rooms again": on its way, done, or refused (nothing changed then).
  const [refresh, setRefresh] = useState<{ state: "idle" | "busy" | "done"; error?: string }>({
    state: "idle",
  });
  const [saveError, setSaveError] = useState<string | null>(null);
  // The rooms the last refused save named; a room drops out once the owner changes it.
  const [flagged, setFlagged] = useState<readonly string[]>([]);
  const [saved, setSaved] = useState(false);
  // The owner's answer about the rates that don't name their meals, for exactly the list it was given on.
  const [mealsAnswer, setMealsAnswer] = useState<{ list: string; confirmed: boolean } | null>(null);
  // The page builds its actions on every render; the reads use the latest without reading again.
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  /** Shows an answer; `keep` merges the owner's edits as they are when the answer arrives. */
  const show = useCallback((next: SelfServeMatching, keep = false) => {
    setView((current) => ({
      matching: next,
      edits: editsFor(
        next,
        keep && current.matching ? { edits: current.edits, from: current.matching } : undefined,
      ),
    }));
  }, []);

  /** Reads the rooms; `keep` keeps the owner's edits where the rooms still allow them. */
  const load = useCallback(
    async (signal?: AbortSignal, keep = false) => {
      setLoadFailed(false);
      setReading(true);
      try {
        const next = await actionsRef.current.getMatching(ota, signal);
        if (!signal?.aborted) show(next, keep);
      } catch {
        if (!signal?.aborted) setLoadFailed(true);
      } finally {
        if (!signal?.aborted) setReading(false);
      }
    },
    [ota, show],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // The screen replaces the channel cards: move focus to its heading.
  useEffect(() => headingRef.current?.focus(), []);
  // Save turns itself off once saved: focus moves to what the save says.
  useEffect(() => {
    if (saved) statusRef.current?.focus();
  }, [saved]);

  const rows = useMemo(() => {
    if (!matching) return [];
    return matching.channelRooms.map((room) => {
      const match = matching.matches.find((item) => item.externalRoomId === room.externalRoomId);
      const choice = choices[room.externalRoomId];
      const changed = choice !== savedChoice(match);
      const vayada = choice
        ? matching.vayadaRooms.find((item) => item.roomTypeId === choice)
        : undefined;
      // A saved room the API no longer offers (archived, or its prices unpublished): pick again.
      const gone = typeof choice === "string" && vayada === undefined;
      const warning =
        !gone &&
        (changed ? selfServeGuestWarning(room, vayada ?? null) : Boolean(match?.guestWarning));
      const placed = vayada ? selfServePlaceRates(room, vayada) : [];
      return { room, match, choice, changed, vayada, gone, warning, placed };
    });
  }, [matching, choices]);

  const markupPercent = markupValue(markup);
  const undecided = rows.filter((row) => row.choice === undefined || row.gone);
  // A chosen room none of the channel's rates can sell at: the API would refuse it.
  const unsellable = rows.filter(
    (row) => row.vayada && !row.placed.some((rate) => rate.offer?.offerId),
  );
  const unconfirmed = rows.filter((row) => row.warning && !confirms[row.room.externalRoomId]);
  // Rates that don't say what they include, sold at an offer with fewer meals than another.
  const silent = rows.flatMap((row) =>
    row.placed.flatMap((rate) =>
      rate.mealAssumed && rate.offer ? [{ row, rate, offer: rate.offer }] : [],
    ),
  );
  const vouched = (id: string) =>
    silent
      .filter(({ row }) => row.room.externalRoomId === id)
      .map(({ rate, offer }) => ({
        externalRateId: rate.externalRateId,
        offerId: offer.offerId!,
        meal: offer.nameKey.meal,
      }));
  // An answer counts for the list it was given on: the rates and their names, offers and meals.
  const silentList = JSON.stringify(
    silent.map(({ row, rate, offer }) => [
      row.room.externalRoomId,
      rate.externalRateId,
      rateName(row.room, rate.externalRateId),
      offer.offerId,
      offer.nameKey.meal,
    ]),
  );
  const mealsSaved =
    silent.length > 0 && silent.every(({ row }) => !row.changed && row.match?.mealWarningConfirmed);
  const mealsConfirmed =
    mealsAnswer?.list === silentList ? mealsAnswer.confirmed : Boolean(mealsSaved);
  const mealsOpen = silent.length > 0 && !mealsConfirmed;
  // Anything the API doesn't hold yet, a suggestion nobody saved included.
  const edited =
    matching !== null &&
    (rows.some(
      (row) =>
        row.changed || (row.match !== undefined && !row.match.decided && row.choice !== undefined),
    ) ||
      markupPercent !== markupValue(matching.markupPercent) ||
      (silent.length > 0 && mealsConfirmed !== mealsSaved) ||
      rows.some(
        (row) =>
          row.warning &&
          confirms[row.room.externalRoomId] !== Boolean(row.match?.guestWarningConfirmed),
      ));
  // The hotel's prices or the channel's rates moved since the save: the same choices need saving again.
  const outdated = rows.some((row) => row.match?.outdated && !row.changed);
  const dirty = edited || (owner && outdated);
  const canSave =
    owner &&
    !saving &&
    !reading &&
    dirty &&
    undecided.length === 0 &&
    unsellable.length === 0 &&
    unconfirmed.length === 0 &&
    !mealsOpen &&
    markupPercent !== null;

  const save = async () => {
    if (!matching || markupPercent === null) return;
    setSaving(true);
    setRefresh({ state: "idle" });
    setSaveError(null);
    setFlagged([]);
    setSaved(false);
    try {
      const next = await actionsRef.current.saveMatching(ota, {
        markupPercent,
        roomsReadAt: matching.roomsReadAt,
        rooms: rows.map((row) => ({
          externalRoomId: row.room.externalRoomId,
          roomTypeId: row.choice ?? null,
          ...(row.warning && confirms[row.room.externalRoomId]
            ? { confirmGuests: { channel: row.room.maxGuests!, room: row.vayada!.maxGuests! } }
            : {}),
          ...(row.placed.some((rate) => rate.mealAssumed)
            ? { confirmMeals: vouched(row.room.externalRoomId) }
            : {}),
        })),
      });
      show(next);
      setSaved(true);
    } catch (error) {
      setSaveError(matchingErrorKey(error));
      setFlagged(refusedRooms(error));
      const code =
        error instanceof ApiErrorResponse && error.status === 409
          ? (error.data as { code?: unknown } | undefined)?.code
          : undefined;
      if (typeof code === "string" && ROOM_REFUSALS.has(code)) await load(undefined, true);
      // The API didn't take these answers: ask again, whatever the rooms look like now.
      if (code === "guest_warning_unconfirmed") {
        const ids = refusedRooms(error);
        setEdits((current) => ({
          ...current,
          confirms: { ...current.confirms, ...Object.fromEntries(ids.map((id) => [id, false])) },
        }));
      }
      if (code === "meals_unconfirmed") setMealsAnswer({ list: silentList, confirmed: false });
    } finally {
      setSaving(false);
    }
  };

  // Its own fieldset is off while it reads, which drops the focus: the button takes it back.
  const refreshButton = useRef<HTMLButtonElement>(null);
  const refreshed = useRef(false);
  useEffect(() => {
    if (reading || !refreshed.current) return;
    refreshed.current = false;
    if (document.activeElement === document.body) refreshButton.current?.focus();
  }, [reading]);
  const refreshRooms = async () => {
    refreshed.current = true;
    setRefresh({ state: "busy" });
    setReading(true);
    try {
      const next = await actionsRef.current.refreshMatching(ota);
      show(next, true);
      setFlagged([]);
      setSaveError(null);
      setSaved(false);
      setLoadFailed(false);
      setRefresh({ state: "done" });
    } catch (error) {
      setRefresh({ state: "idle", error: matchingErrorKey(error) });
    } finally {
      setReading(false);
    }
  };

  const priceText = () =>
    markupPercent === null
      ? "–"
      : Number(markupPercent) === 0
        ? t(`${K}.match.priceSame`)
        : t(`${K}.match.price`, {
            markup: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
              Number(markupPercent),
            ),
          });
  const price = (row: (typeof rows)[number]) => (row.choice && !row.gone ? priceText() : "–");

  // Named as Rooms & Rates names it, in the hotel's language (the API's `name` is English, for logs).
  const nameOf = (vayada: SelfServeVayadaRoom, offer: SelfServeVayadaRoom["offers"][number]) =>
    offerName(offer.nameKey, vayada.offers.indexOf(offer) + 1, t);

  const rateLines = (row: (typeof rows)[number]): RateLine[] => {
    const { vayada } = row;
    if (!vayada) return [];
    const lines = row.placed.map(({ externalRateId, offer }) => {
      const rate = shownRate(row.room, externalRateId);
      const says = row.room.rates.find((item) => item.externalRateId === externalRateId)?.says;
      const text = offer
        ? // Published, but its price hasn't reached Channex: the owner waits, another room won't help.
          t(`${K}.match.rate.${offer.offerId ? "placed" : "waiting"}`, {
            rate,
            offer: nameOf(vayada, offer),
          })
        : t(
            `${K}.match.rate.${
              says?.meal === "unclear" || says?.cancellation === "unclear" ? "unclear" : "notSold"
            }`,
            { rate },
          );
      return { key: externalRateId, text };
    });
    return row.match?.outdated && !row.changed
      ? [{ key: "outdated", text: t(`${K}.match.rate.outdated`) }, ...lines]
      : lines;
  };

  /** The rooms by name; the words for one room quote its name themselves. */
  const roomNames = (some: typeof rows) =>
    some.length === 1
      ? some[0].room.name
      : listText(
          some.map((row) => row.room.name),
          locale,
        );
  const title = t(`${K}.match.title.${ota}`);
  return (
    <Panel label={title}>
      {stepper && <Stepper current={3} />}
      <button
        type="button"
        onClick={onBack}
        className="inline-flex w-fit items-center gap-1.5 text-[13px] font-semibold text-primary-600 hover:text-primary-700"
      >
        <ArrowLeftIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        {t(`${K}.match.back`)}
      </button>
      <div className="flex flex-col gap-1.5">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold text-gray-900 focus:outline-none"
        >
          {title}
        </h2>
        <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.match.body.${ota}`)}</p>
        {owner && ota === "airbnb" && (
          <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.match.otherHotels`)}</p>
        )}
        {!owner && (
          <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.match.ownerOnly`)}</p>
        )}
      </div>

      {!matching ? (
        loadFailed ? (
          <div role="alert" className="flex flex-col gap-3 rounded-lg bg-gray-50 p-4">
            <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.match.loadError`)}</p>
            <button
              type="button"
              onClick={() => void load()}
              className={`${secondaryButton} w-fit`}
            >
              {t(`${K}.match.tryAgain`)}
            </button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-gray-600">
            <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
            {t(`${K}.match.loading`)}
          </p>
        )
      ) : (
        <>
          {loadFailed && (
            <div role="alert" className="flex flex-col gap-3 rounded-lg bg-red-50 p-4">
              <p className="text-[13px] leading-5 text-red-800">{t(`${K}.match.loadError`)}</p>
              <button
                type="button"
                onClick={() => void load(undefined, true)}
                disabled={reading}
                className={`${secondaryButton} w-fit`}
              >
                {t(`${K}.match.tryAgain`)}
              </button>
            </div>
          )}
          {/* Nothing changes while a save or a re-read is on its way: its answer merges with the edits. */}
          <fieldset disabled={saving || reading} className="flex min-w-0 flex-col gap-5">
            <div>
              <div
                aria-hidden="true"
                className="hidden gap-4 border-b border-gray-100 pb-2 text-xs font-semibold uppercase tracking-wide text-gray-500 lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_64px_minmax(0,0.9fr)]"
              >
                <span>{t(`${K}.match.column.channel.${ota}`)}</span>
                <span>{t(`${K}.match.column.room`)}</span>
                <span>{t(`${K}.match.column.guests`)}</span>
                <span>{t(`${K}.match.column.price`)}</span>
              </div>
              <ul>
                {rows.map((row) => (
                  <MatchRow
                    key={row.room.externalRoomId}
                    ota={ota}
                    owner={owner}
                    channelName={channelName}
                    room={row.room}
                    match={row.match}
                    choice={row.choice}
                    vayadaRooms={matching.vayadaRooms}
                    gone={row.gone}
                    flagged={flagged.includes(row.room.externalRoomId)}
                    errorId={saveErrorId}
                    vayadaName={row.vayada?.name ?? null}
                    vayadaGuests={row.vayada?.maxGuests ?? null}
                    warning={row.warning}
                    confirmed={confirms[row.room.externalRoomId] === true}
                    price={price(row)}
                    rateLines={rateLines(row)}
                    onChoose={(choice) => {
                      const id = row.room.externalRoomId;
                      setSaved(false);
                      setFlagged((current) => current.filter((item) => item !== id));
                      // Back on the saved room: its saved confirmation counts again.
                      const confirmed =
                        choice === savedChoice(row.match) &&
                        Boolean(row.match?.guestWarningConfirmed);
                      setEdits((current) => ({
                        ...current,
                        choices: { ...current.choices, [id]: choice },
                        confirms: { ...current.confirms, [id]: confirmed },
                      }));
                    }}
                    onConfirm={(confirmed) => {
                      const id = row.room.externalRoomId;
                      setFlagged((current) => current.filter((item) => item !== id));
                      setEdits((current) => ({
                        ...current,
                        confirms: { ...current.confirms, [id]: confirmed },
                      }));
                    }}
                  />
                ))}
              </ul>
            </div>

            {owner && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                  <button
                    ref={refreshButton}
                    type="button"
                    onClick={() => void refreshRooms()}
                    disabled={saving || reading}
                    className={`${secondaryButton} w-full sm:w-fit sm:shrink-0`}
                  >
                    {refresh.state === "busy" && (
                      <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
                    )}
                    {t(`${K}.match.${refresh.state === "busy" ? "refreshing" : "refresh"}`)}
                  </button>
                  <p className="text-[13px] leading-5 text-gray-600">
                    {t(`${K}.match.refreshHint`, { channel: channelName })}
                  </p>
                </div>
                <p role="status" className="text-[13px] leading-5 text-green-800">
                  {refresh.state === "done" && t(`${K}.match.refreshed`, { channel: channelName })}
                </p>
                {refresh.error && (
                  <p role="alert" className="text-[13px] leading-5 text-red-700">
                    {t(refresh.error, { channel: channelName })}
                  </p>
                )}
              </div>
            )}

            {silent.length > 0 && (
              <div
                role="group"
                aria-labelledby={mealsId}
                className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-4"
              >
                <p id={mealsId} className="text-sm font-semibold leading-5 text-amber-900">
                  {t(`${K}.match.meals.title`)}
                </p>
                <p className="text-[13px] leading-5 text-amber-900">
                  {t(`${K}.match.meals.body.${ota}`)}
                </p>
                <ul className="flex list-disc flex-col gap-0.5 pl-5">
                  {silent.map(({ row, rate, offer }) => (
                    <li
                      key={`${row.room.externalRoomId}:${rate.externalRateId}`}
                      className="text-[13px] leading-5 text-gray-900 [overflow-wrap:anywhere]"
                    >
                      {t(`${K}.match.meals.line.${offer.nameKey.meal}`, {
                        room: row.room.name,
                        rate: shownRate(row.room, rate.externalRateId),
                        offer: row.vayada ? nameOf(row.vayada, offer) : offer.name,
                      })}
                    </li>
                  ))}
                </ul>
                {owner ? (
                  <label className="flex items-start gap-2 text-[13px] font-medium leading-5 text-gray-900">
                    <input
                      type="checkbox"
                      aria-describedby={mealsHintId}
                      checked={mealsConfirmed}
                      onChange={(event) => {
                        const asked = silent.map(({ row }) => row.room.externalRoomId);
                        setFlagged((current) => current.filter((id) => !asked.includes(id)));
                        setMealsAnswer({ list: silentList, confirmed: event.target.checked });
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300"
                    />
                    {t(
                      `${K}.match.meals.${
                        silent.every(({ offer }) => offer.nameKey.meal === "room_only")
                          ? "confirmNone"
                          : "confirmShown"
                      }`,
                    )}
                  </label>
                ) : (
                  mealsConfirmed && (
                    <p className="text-[13px] leading-5 text-gray-700">
                      {t(`${K}.match.guestConfirmed`)}
                    </p>
                  )
                )}
                {owner && (
                  <p id={mealsHintId} className="text-[13px] leading-5 text-amber-900">
                    {t(`${K}.match.meals.hint.${ota}`)}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 rounded-lg bg-gray-50 p-4">
              {owner ? (
                <label htmlFor={markupId} className="text-[13px] font-semibold text-gray-900">
                  {t(`${K}.match.markup.label.${ota}`)}
                </label>
              ) : (
                <p className="text-[13px] font-semibold text-gray-900">
                  {t(`${K}.match.markup.label.${ota}`)}
                </p>
              )}
              {owner ? (
                <div className="flex items-center gap-2 text-sm text-gray-700">
                  <span>{t(`${K}.match.markup.yourPrice`)}</span>
                  <input
                    id={markupId}
                    inputMode="decimal"
                    autoComplete="off"
                    value={markup}
                    aria-invalid={markupPercent === null}
                    aria-describedby={`${markupId}-hint`}
                    onChange={(event) => {
                      const value = event.target.value;
                      setSaved(false);
                      setEdits((current) => ({ ...current, markup: value }));
                    }}
                    className="h-9 w-20 rounded-lg border border-gray-300 px-2 text-right text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                  <span>%</span>
                </div>
              ) : (
                <p className="text-sm text-gray-700">{priceText()}</p>
              )}
              <p id={`${markupId}-hint`} className="text-[13px] leading-5 text-gray-600">
                {markupPercent === null ? (
                  <span className="text-red-700">{t(`${K}.match.markup.invalid`)}</span>
                ) : (
                  t(`${K}.match.markup.hint`)
                )}
              </p>
            </div>
          </fieldset>

          {/* Why Save is off, the first reason only; always there, so a change is announced. */}
          {owner && (
            <div id={reasonId} aria-live="polite" className="text-[13px] leading-5 text-amber-800">
              {undecided.length > 0
                ? t(`${K}.match.unmatched.${undecided.length === 1 ? "one" : "other"}`, {
                    rooms: roomNames(undecided),
                  })
                : unsellable.length > 0
                  ? t(`${K}.match.unsellable.${unsellable.length === 1 ? "one" : "other"}`, {
                      rooms: roomNames(unsellable),
                    })
                  : unconfirmed.length > 0
                    ? t(`${K}.match.confirmNeeded`)
                    : mealsOpen && t(`${K}.match.meals.needed`)}
            </div>
          )}

          {owner && (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
              <button
                type="button"
                onClick={() => void save()}
                disabled={!canSave}
                aria-describedby={reasonId}
                className={`${primaryButton} w-full sm:w-fit sm:shrink-0`}
              >
                {saving && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
                {t(`${K}.match.${saving ? "saving" : "save"}`)}
              </button>
              <p className="text-[13px] leading-5 text-gray-600">
                {edited
                  ? t(`${K}.match.unsaved`)
                  : outdated && unsellable.length === 0
                    ? t(`${K}.match.outdated`)
                    : t(`${K}.match.saveHint`, { channel: channelName })}
              </p>
            </div>
          )}
          {saveError && (
            <p id={saveErrorId} role="alert" className="text-[13px] leading-5 text-red-700">
              {t(saveError, { channel: channelName })}
            </p>
          )}
          {/* After a save, or when the saved set isn't complete (a room's prices changed since). */}
          {!dirty &&
            (saved ||
              (!matching.complete &&
                rows.length > 0 &&
                rows.every((row) => row.match?.decided))) && (
              <p
                ref={statusRef}
                tabIndex={-1}
                role="status"
                className={`rounded-lg p-3 text-[13px] leading-5 ${
                  matching.complete ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900"
                }`}
              >
                {t(`${K}.match.${matching.complete ? "saved" : "savedIncomplete"}`)}
              </p>
            )}
          {owner && onGoLive && !dirty && matching.complete && (
            <button
              type="button"
              onClick={onGoLive}
              className={`${saved ? primaryButton : secondaryButton} w-full sm:w-fit`}
            >
              {t(`${K}.goLive.open`)}
            </button>
          )}
        </>
      )}
    </Panel>
  );
}

function MatchRow({
  ota,
  owner,
  channelName,
  room,
  match,
  choice,
  vayadaRooms,
  gone,
  flagged,
  errorId,
  vayadaName,
  vayadaGuests,
  warning,
  confirmed,
  price,
  rateLines,
  onChoose,
  onConfirm,
}: {
  ota: ChannelManagerOta;
  owner: boolean;
  channelName: string;
  room: SelfServeChannelRoom;
  match: SelfServeRoomMatch | undefined;
  choice: Choice;
  vayadaRooms: SelfServeMatching["vayadaRooms"];
  gone: boolean;
  /** Named by the last refused save. */
  flagged: boolean;
  /** The refusal's words, for a flagged row. */
  errorId: string;
  vayadaName: string | null;
  vayadaGuests: number | null;
  warning: boolean;
  confirmed: boolean;
  price: string;
  rateLines: RateLine[];
  onChoose: (choice: Choice) => void;
  onConfirm: (confirmed: boolean) => void;
}) {
  const { t } = useTranslation();
  const selectId = useId();
  const warningId = useId();
  const chosen =
    choice === undefined
      ? t(`${K}.match.notMatched`)
      : choice === null
        ? t(`${K}.match.notSold`)
        : gone
          ? t(`${K}.match.gone`)
          : vayadaName;
  const open = choice === undefined || gone;
  const small = "text-xs font-semibold uppercase tracking-wide text-gray-500 lg:hidden";
  return (
    <li
      className={`flex flex-col gap-3 border-b border-gray-100 py-4 last:border-b-0 lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_64px_minmax(0,0.9fr)] lg:gap-4 ${
        flagged ? "-mx-2 rounded-lg bg-red-50 px-2" : ""
      }`}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className={small}>{t(`${K}.match.column.channel.${ota}`)}</span>
        <p className="text-sm font-semibold leading-5 text-gray-900 [overflow-wrap:anywhere]">
          {room.name}
        </p>
        {rateLines.length === 0 ? (
          room.rates.length > 0 && (
            <p className="text-xs leading-[18px] text-gray-500">
              {ota === "airbnb"
                ? t(`${K}.match.markup.label.airbnb`)
                : room.rates.map((rate) => rate.name).join(" · ")}
            </p>
          )
        ) : (
          <ul className="flex flex-col gap-0.5">
            {rateLines.map((line) => (
              <li
                key={line.key}
                className="text-xs leading-[18px] text-gray-600 [overflow-wrap:anywhere]"
              >
                {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span aria-hidden="true" className={small}>
          {t(`${K}.match.column.room`)}
        </span>
        {owner ? (
          <select
            id={selectId}
            aria-label={`${t(`${K}.match.column.room`)}: ${room.name}`}
            aria-invalid={flagged || undefined}
            aria-describedby={flagged ? errorId : undefined}
            value={choice === undefined ? "" : choice === null ? DONT_SELL : choice}
            onChange={(event) =>
              onChoose(event.target.value === DONT_SELL ? null : event.target.value || undefined)
            }
            className={`h-10 w-full min-w-0 rounded-lg border px-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 disabled:bg-gray-50 ${
              flagged
                ? "border-red-400 text-gray-900"
                : open
                  ? "border-amber-400 text-gray-500"
                  : "border-gray-300 text-gray-900"
            }`}
          >
            <option value="" disabled>
              {t(`${K}.match.choose`)}
            </option>
            {gone && (
              <option value={choice ?? ""} disabled>
                {t(`${K}.match.gone`)}
              </option>
            )}
            {vayadaRooms.map((vayada) => (
              <option key={vayada.roomTypeId} value={vayada.roomTypeId}>
                {vayada.name}
              </option>
            ))}
            <option value={DONT_SELL}>{t(`${K}.match.dontSell`)}</option>
          </select>
        ) : (
          <p className="text-sm text-gray-900 [overflow-wrap:anywhere]">{chosen}</p>
        )}
        {match?.suggested && !match.decided && choice === match.roomTypeId && (
          <span className="text-xs text-gray-500">{t(`${K}.match.suggested`)}</span>
        )}
      </div>
      <div className="flex items-baseline gap-2 lg:flex-col lg:gap-1">
        <span className={small}>{t(`${K}.match.column.guests`)}</span>
        <span className="text-sm text-gray-700" title={t(`${K}.match.guestsTitle`)}>
          <span className="sr-only">{t(`${K}.match.guestsTitle`)}: </span>
          {room.maxGuests ?? "–"} · {choice && !gone ? (vayadaGuests ?? "–") : "–"}
        </span>
      </div>
      <div className="flex items-baseline gap-2 lg:flex-col lg:gap-1">
        <span className={small}>{t(`${K}.match.column.price`)}</span>
        <span className="text-sm text-gray-700">{price}</span>
      </div>
      {warning && (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 lg:col-span-4">
          <p id={warningId} className="flex gap-2 text-[13px] leading-5 text-amber-900">
            <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {t(`${K}.match.guestWarning`, {
              channel: channelName,
              channelGuests: room.maxGuests ?? "–",
              room: vayadaName ?? "",
              roomGuests: vayadaGuests ?? "–",
            })}
          </p>
          {owner ? (
            <label className="flex items-start gap-2 text-[13px] leading-5 text-gray-800">
              <input
                type="checkbox"
                aria-describedby={warningId}
                checked={confirmed}
                onChange={(event) => onConfirm(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
              />
              {t(`${K}.match.guestConfirm`)}
            </label>
          ) : (
            confirmed && (
              <p className="text-[13px] leading-5 text-gray-700">
                {t(`${K}.match.guestConfirmed`)}
              </p>
            )
          )}
        </div>
      )}
    </li>
  );
}
