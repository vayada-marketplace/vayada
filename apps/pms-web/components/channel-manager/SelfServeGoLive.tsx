"use client";

import { ArrowLeftIcon, ArrowPathIcon } from "@heroicons/react/24/outline";
import type { ChannelManagerOta, SelfServeLowestPrice } from "@vayada/domain-pms-channex";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeChannel,
  SelfServeGoLiveCheck,
  SelfServeMatching,
} from "@/services/channelManager/selfServe";

import { listText, stayText } from "./channelManagerText";
import {
  ChannelProblem,
  ContactLink,
  K,
  Panel,
  PauseSelling,
  StateIcon,
  Stepper,
  channelErrorKey,
  checkAgainNow,
  pausableNow,
  primaryButton,
  secondaryButton,
  useRefusal,
  type RowState,
} from "./selfServeParts";

/** How often a running check is read again (contract: 3–5 s). */
const CHECK_POLL_MS = 4_000;

export type GoLiveActions = {
  /** The last check; null before the first one. */
  getCheck: (ota: ChannelManagerOta, signal?: AbortSignal) => Promise<SelfServeGoLiveCheck | null>;
  startCheck: (ota: ChannelManagerOta) => Promise<SelfServeGoLiveCheck>;
  goLive: (ota: ChannelManagerOta, checkId: string) => Promise<void>;
  /** Reads the channels again: a finished check moves the channel's phase. */
  refreshChannels: () => Promise<void>;
  /** The saved matches (screen 4's read): which channel rooms and rates vayada doesn't map (VAY-2712). */
  getMatching: (ota: ChannelManagerOta, signal?: AbortSignal) => Promise<SelfServeMatching>;
};

/**
 * VAY-2712: the channel rooms and rates vayada doesn't map, which Booking.com keeps selling with its extranet's own
 * prices and open nights: a room on "Don't sell this room" with its rates, and on a matched room each rate placed on
 * no offer (no published price fits, unclear terms, or its offer has no Channex rate yet). In the channel's order.
 * Left out: a rate Channex holds with "no sales" (`closedOnChannel`, mapped by an earlier send), and a rate Booking.com
 * derives from another (`readonly`) when its room has a placed rate: it follows its parent's prices, taken to be that
 * placed rate. Unsafe corner: the API doesn't name the parent, so a derived rate whose parent is unplaced (or closed)
 * while another rate of the room is placed is left out although Booking.com may sell it at extranet prices. A room
 * whose every rate is left out isn't listed; a "Don't sell" room shows "every rate" only when none is.
 */
type ExtranetRoom = Readonly<{
  externalRoomId: string;
  room: string;
  rates: readonly string[] | "all";
  /** On "Don't sell this room": named rates say so too. */
  dontSell: boolean;
}>;

export function extranetRates(matching: SelfServeMatching): readonly ExtranetRoom[] {
  return matching.channelRooms.flatMap((room): ExtranetRoom[] => {
    const match = matching.matches.find((one) => one.externalRoomId === room.externalRoomId);
    if (!match?.decided || room.rates.length === 0) return [];
    const { externalRoomId, name } = room;
    const placed = (externalRateId: string) =>
      match.roomTypeId !== null &&
      Boolean(match.rates.find((one) => one.externalRateId === externalRateId)?.offerId);
    const anyPlaced = room.rates.some((rate) => placed(rate.externalRateId));
    const left = room.rates.filter(
      (rate) =>
        !placed(rate.externalRateId) && !rate.closedOnChannel && !(rate.readonly && anyPlaced),
    );
    if (left.length === 0) return [];
    const dontSell = match.roomTypeId === null;
    if (dontSell && left.length === room.rates.length)
      return [{ externalRoomId, room: name, rates: "all", dontSell }];
    return [{ externalRoomId, room: name, rates: left.map((rate) => rate.name), dontSell }];
  });
}

/** Whole amounts without decimals ("IDR 1,600,000"), others with the decimals the API sent, never rounded
 * here (a forint price can have two); an amount or currency it can't format shows as the API sent it. */
function money(amount: string, currency: string, locale: string) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${currency} ${amount}`;
  const decimals = Number.isInteger(value) ? 0 : (amount.split(".")[1]?.length ?? 0);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  } catch {
    return `${currency} ${amount}`;
  }
}

function longDate(date: string, locale: string) {
  try {
    return new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00.000Z`));
  } catch {
    return date;
  }
}

/** The check row a stopped channel step belongs to. */
const STEP_ROW: Partial<Record<string, "rooms" | "bookings" | "nights" | "price">> = {
  matches_write_failed: "rooms",
  bookings_import_failed: "bookings",
  availability_check_failed: "nights",
  prices_check_failed: "price",
};

/**
 * Screen 5: the check before a channel sells, then go live. The check brings in the channel's bookings and
 * reads the free rooms back, so a room that's already sold there can't sell twice. Going live needs a check
 * that passed and that nothing changed since (the channel reads `ready_to_go_live`), and the owner's tick.
 */
export function GoLive({
  channel,
  owner,
  actions,
  onRetry,
  onPause,
  onBack,
  onChangeMatches,
  stepper = true,
}: {
  channel: SelfServeChannel;
  owner: boolean;
  actions: GoLiveActions;
  onRetry: () => Promise<void>;
  /** Pause, from a go live that stopped after its open mappings went out (#4634). */
  onPause: () => Promise<void>;
  onBack: () => void;
  onChangeMatches: () => void;
  /** The steps above the screen; a channel that has sold opens it from screen 6, without them. */
  stepper?: boolean;
}) {
  const { t, locale } = useTranslation();
  const { ota, phase, problem, updatedAt } = channel;
  const name = t(`channelManager.channels.${ota === "booking_com" ? "bookingCom" : "airbnb"}`);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // undefined: not read yet. null: no check has run.
  const [check, setCheck] = useState<SelfServeGoLiveCheck | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<"check" | "go" | null>(null);
  const [error, setError] = useRefusal(`${phase}:${problem}:${check?.checkId}`);
  // Which press the error is from: "That didn't work" from Go live while it goes live is a lost answer.
  const [failedPress, setFailedPress] = useState<"check" | "go" | null>(null);
  // The check the owner ticked the box for: another check asks again.
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  // A check go live refused as outdated (a price or room changed elsewhere): only a new check helps.
  const [outdatedFor, setOutdatedFor] = useState<string | null>(null);
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  }, [actions]);
  // Only the newest read or press counts: a read that left before "Check again" must not undo it.
  const latest = useRef(0);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const turn = ++latest.current;
      try {
        const next = await actionsRef.current.getCheck(ota, signal);
        if (!signal?.aborted && turn === latest.current) {
          setCheck(next);
          // Cleared only by a read that worked: a failing poll doesn't make the alert blink.
          setLoadFailed(false);
        }
      } catch {
        if (!signal?.aborted && turn === latest.current) setLoadFailed(true);
      }
    },
    [ota],
  );

  // Read on opening, and whenever the channel moved (a step finished, stopped, or was retried).
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, updatedAt]);

  // A stopped step waits for Retry: nothing runs until then. A pause ends a check (it reads `done` with
  // `check_stopped`); while the pause is confirmed, it isn't followed. A check started from `paused` is.
  const running = check?.status === "running" && !problem && phase !== "pausing";
  // The check is done, the channel not yet moved on (its next read is due): no verdict until it has.
  const finishing = check?.status === "done" && phase === "checking" && !problem;
  useEffect(() => {
    if (!running) return;
    const look = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = setInterval(look, CHECK_POLL_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [running, load]);

  // The check this screen followed has finished: the channel's phase moved with it.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!check) return;
    if (check.status === "running") followed.current = check.checkId;
    else if (followed.current === check.checkId) {
      followed.current = null;
      void actionsRef.current.refreshChannels();
    }
  }, [check]);

  useEffect(() => headingRef.current?.focus(), []);
  // Gone live from here: back to the cards, which say it sells now.
  const lastPhase = useRef(phase);
  useEffect(() => {
    const was = lastPhase.current;
    lastPhase.current = phase;
    if (was === "going_live" && phase === "live" && !problem) onBack();
  }, [phase, problem, onBack]);

  const press = async (what: "check" | "go", act: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await act();
    } catch (failure) {
      const code =
        failure instanceof ApiErrorResponse && failure.status === 409
          ? (failure.data as { code?: unknown } | undefined)?.code
          : undefined;
      // An outdated check says so in its own note, which stays when the channel moves.
      if (what === "go" && code === "check_outdated" && check) setOutdatedFor(check.checkId);
      else {
        setError(channelErrorKey(failure));
        setFailedPress(what);
      }
    } finally {
      setBusy(null);
    }
  };
  const startCheck = () =>
    press("check", async () => {
      const next = await actionsRef.current.startCheck(ota);
      latest.current += 1;
      setLoadFailed(false);
      setCheck(next);
      // Out of a stopped go live: until the channel reads `checking`, the stopped view (and its buttons) would stay,
      // and nothing follows a check under a problem. Starting… shows until then.
      if (problem) await actionsRef.current.refreshChannels();
    });

  const going = phase === "going_live";
  const passed =
    phase === "ready_to_go_live" &&
    check?.status === "done" &&
    check.canGoLive &&
    check.checkId !== outdatedFor &&
    !problem;
  // A live channel with nothing new to send: its last check is the one it went live with.
  const upToDate =
    phase === "live" && channel.selling && !channel.changesPending && check?.canGoLive === true;
  const confirmed = check != null && confirmedFor === check.checkId;
  // VAY-2712: what Booking.com keeps selling from its extranet, once the saved matches are what the check verified
  // (passed: a save takes the phase back) or what Channex holds (a live channel with nothing pending). Read again for
  // each run of a check (a Retry keeps its id); a failed read leaves the note out.
  const extranetFor =
    (passed || upToDate) && ota === "booking_com" && check
      ? `${check.checkId}:${check.finishedAt}`
      : null;
  const [extranetRead, setExtranetRead] = useState<{
    key: string;
    left: readonly ExtranetRoom[];
  } | null>(null);
  useEffect(() => {
    if (!extranetFor) return;
    const controller = new AbortController();
    actionsRef.current.getMatching(ota, controller.signal).then(
      (matching) => {
        if (!controller.signal.aborted)
          setExtranetRead({ key: extranetFor, left: extranetRates(matching) });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [extranetFor, ota]);
  const extranet = extranetRead?.key === extranetFor ? extranetRead.left : [];
  const title = t(`${K}.goLive.title`, { channel: name });

  return (
    <Panel label={title}>
      {stepper && <Stepper current={4} />}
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
        <p className="text-sm leading-[22px] text-gray-600">
          {t(`${K}.goLive.body`, { channel: name })}
        </p>
        {!owner && (
          <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.goLive.ownerOnly`)}</p>
        )}
      </div>

      {loadFailed && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg bg-red-50 p-4">
          <p className="text-[13px] leading-5 text-red-800">{t(`${K}.goLive.loadError`)}</p>
          <button type="button" onClick={() => void load()} className={`${secondaryButton} w-fit`}>
            {t(`${K}.match.tryAgain`)}
          </button>
        </div>
      )}
      {check === undefined && !loadFailed && (
        <p role="status" className="flex items-center gap-2 text-sm text-gray-600">
          <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
          {t(`${K}.goLive.loading`)}
        </p>
      )}
      {check === null && !owner && (
        <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.goLive.none`)}</p>
      )}
      {check && (
        <CheckRows
          ota={ota}
          check={check}
          running={running}
          stopped={problem ? STEP_ROW[problem] : undefined}
          name={name}
          locale={locale}
        />
      )}

      {problem && <ChannelProblem channel={channel} owner={owner} onRetry={onRetry} />}
      {/* VAY-2658 (#4634): a go live that stopped. Once its open mappings went out Booking.com may sell, and Pause is
          the way out; before that (nothing sells), it can be left with "Check again", which sends every match with
          "no sales" again. The card opens this screen for it. */}
      {owner && going && problem && pausableNow(channel) ? (
        // The stopped go live says so in its problem card: the question adds nothing it ends.
        <PauseSelling name={name} available ends={null} onPause={onPause} />
      ) : (
        owner &&
        checkAgainNow(channel) && (
          <button
            type="button"
            onClick={() => void startCheck()}
            disabled={busy !== null}
            className={`${secondaryButton} w-fit`}
          >
            {busy === "check" && (
              <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
            )}
            {t(`${K}.goLive.${busy === "check" ? "starting" : "again"}`)}
          </button>
        )
      )}

      {going && !problem ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg bg-gray-50 p-3 text-[13px] leading-5 text-gray-700"
        >
          <ArrowPathIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
          {t(`${K}.goLive.goingBody`, { channel: name })}
        </p>
      ) : phase === "pausing" && !problem ? (
        // Nothing can start until Channex confirms the pause: then "Check again", from paused.
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg bg-gray-50 p-3 text-[13px] leading-5 text-gray-700"
        >
          <ArrowPathIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
          {t(`${K}.live.pausingBody`, { channel: name })}
        </p>
      ) : running || finishing ? (
        <p role="status" className="text-[13px] leading-5 text-gray-600">
          {t(`${K}.goLive.running`)}
        </p>
      ) : (
        check !== undefined &&
        !problem && (
          <>
            {upToDate ? (
              <p className="rounded-lg bg-green-50 p-3 text-[13px] leading-5 text-green-800">
                {t(`${K}.goLive.upToDate`, { channel: name })}
              </p>
            ) : (
              check?.status === "done" &&
              check.canGoLive &&
              !passed && (
                <p
                  role={check.checkId === outdatedFor ? "alert" : undefined}
                  className="rounded-lg bg-amber-50 p-3 text-[13px] leading-5 text-amber-900"
                >
                  {t(
                    check.checkId === outdatedFor
                      ? `${K}.channel.refusal.check_outdated`
                      : `${K}.goLive.outdated`,
                  )}
                </p>
              )
            )}
            {check?.blockers.includes("check_stopped") && (
              <p className="rounded-lg bg-amber-50 p-3 text-[13px] leading-5 text-amber-900">
                {t(`${K}.goLive.checkStopped`, { channel: name })}
              </p>
            )}
            {check?.blockers.includes("check_failed") && (
              <div className="flex flex-col gap-2 rounded-lg bg-amber-50 p-3">
                <p className="text-[13px] leading-5 text-amber-900">
                  {t(`${K}.goLive.checkFailed`)}
                </p>
                <ContactLink />
              </div>
            )}
            {extranet.length > 0 && (
              <div className="flex flex-col gap-1.5 rounded-lg bg-amber-50 p-3 text-[13px] leading-5 text-amber-900">
                <p className="font-semibold">
                  {t(`${K}.goLive.extranet.title`, { channel: name })}
                </p>
                <p>{t(`${K}.goLive.extranet.body`, { channel: name })}</p>
                <ul className="list-disc pl-5">
                  {extranet.map((left) => (
                    <li key={left.externalRoomId}>
                      {left.rates === "all"
                        ? t(`${K}.goLive.extranet.room`, { room: left.room })
                        : t(`${K}.goLive.extranet.${left.dontSell ? "dontSellRates" : "rates"}`, {
                            room: left.room,
                            rates: listText(left.rates, locale),
                          })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {owner && passed && (
              <label className="flex items-start gap-3 rounded-lg bg-gray-50 p-4 text-[13px] leading-5 text-gray-800">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy !== null}
                  onChange={(event) => setConfirmedFor(event.target.checked ? check.checkId : null)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300"
                />
                {t(`${K}.goLive.confirm`, { channel: name })}
              </label>
            )}
            {owner && (
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                {passed && (
                  <button
                    type="button"
                    onClick={() =>
                      void press("go", () => actionsRef.current.goLive(ota, check.checkId))
                    }
                    disabled={!confirmed || busy !== null}
                    className={primaryButton}
                  >
                    {busy === "go" && (
                      <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
                    )}
                    {t(`${K}.goLive.${busy === "go" ? "going" : "go"}`, { channel: name })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void startCheck()}
                  disabled={busy !== null}
                  className={passed ? secondaryButton : primaryButton}
                >
                  {busy === "check" && (
                    <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
                  )}
                  {t(`${K}.goLive.${busy === "check" ? "starting" : check ? "again" : "start"}`)}
                </button>
                <button
                  type="button"
                  onClick={onChangeMatches}
                  disabled={busy !== null}
                  className={secondaryButton}
                >
                  {t(`${K}.goLive.changeMatches`)}
                </button>
              </div>
            )}
            {owner && check === null && (
              <p className="text-[13px] leading-5 text-gray-600">
                {t(`${K}.goLive.startHint`, { channel: name })}
              </p>
            )}
            {!owner && (
              <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.goLive.askOwner`)}</p>
            )}
          </>
        )
      )}
      {/* "That didn't work" from Go live while it goes live is a lost answer: the press did work. */}
      {error && !(going && failedPress === "go" && error === `${K}.error.other`) && (
        <p role="alert" className="text-[13px] leading-5 text-red-700">
          {t(error)}
        </p>
      )}
    </Panel>
  );
}

function CheckRows({
  ota,
  check,
  running,
  stopped,
  name,
  locale,
}: {
  ota: ChannelManagerOta;
  check: SelfServeGoLiveCheck;
  running: boolean;
  /** The row whose step stopped (the channel's problem), marked until Retry. */
  stopped?: "rooms" | "bookings" | "nights" | "price";
  name: string;
  locale: string;
}) {
  const { t } = useTranslation();
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const one = (count: number) => (count === 1 ? "one" : "other");
  const { bookings, availability, rooms, priceExample: price, blockers } = check;
  const pending: RowState = running ? "running" : "waiting";

  const bookingsState: RowState =
    stopped === "bookings" || bookings.status === "blocked"
      ? "stopped"
      : bookings.status === "pending"
        ? pending
        : "done";
  const nightsState: RowState =
    stopped === "nights" || availability.status === "mismatch"
      ? "stopped"
      : availability.status === "pending"
        ? pending
        : "done";
  const roomsState: RowState =
    stopped === "rooms" || blockers.includes("matches_incomplete") ? "stopped" : "done";
  // Each has its own way out, and more than one can hold.
  const priceProblems = (
    ["prices_not_published", "offer_changed", "price_below_minimum"] as const
  ).filter((blocker) => blockers.includes(blocker));
  const priceState: RowState =
    stopped === "price" || priceProblems.length ? "stopped" : price ? "done" : pending;
  const guests = (adults: number) =>
    t(`${K}.goLive.price.guests.${one(adults)}`, { count: number(adults) });
  const lowPrice = (low: SelfServeLowestPrice) => ({
    room: low.roomTypeName,
    date: longDate(low.date, locale),
    guests: guests(low.adults),
    price: money(low.price, low.currency, locale),
    channel: name,
  });
  const priceProblem = {
    prices_not_published: check.roomsWithoutPrice.length
      ? t(`${K}.goLive.price.noPrice`, { rooms: listText(check.roomsWithoutPrice, locale) })
      : t(`${K}.goLive.price.notPublished`),
    offer_changed: t(`${K}.goLive.price.offerChanged`, {
      rooms: check.roomsWithChangedOffer.length
        ? listText(check.roomsWithChangedOffer, locale)
        : t(`${K}.goLive.price.someRoom`),
    }),
    price_below_minimum: check.priceBelowMinimum
      ? t(`${K}.goLive.price.belowMinimum`, lowPrice(check.priceBelowMinimum))
      : t(`${K}.goLive.price.belowMinimumUnnamed`, { channel: name }),
  };
  const reason = (code: string) => {
    const key = `${K}.goLive.bookings.reason.${code}`;
    return t(key) === key ? t(`${K}.goLive.bookings.reason.booking_not_imported`) : t(key);
  };

  return (
    <ul>
      <Row
        state={bookingsState}
        title={t(`${K}.goLive.bookings.${bookingsState === "done" ? "title" : "problemTitle"}`, {
          channel: name,
        })}
      >
        {bookings.status === "skipped" && <p>{t(`${K}.goLive.bookings.skipped`)}</p>}
        {(bookings.status === "ok" || bookings.status === "blocked") && (
          <p>
            {t(
              `${K}.goLive.bookings.imported.${bookings.imported === 0 ? "none" : one(bookings.imported)}`,
              { count: number(bookings.imported) },
            )}
          </p>
        )}
        {/* Channex brings existing Booking.com bookings in without these. */}
        {ota === "booking_com" && bookings.imported > 0 && (
          <p>{t(`${K}.goLive.bookings.missingDetails`, { channel: name })}</p>
        )}
        {bookings.notPlaced.length > 0 && (
          <div className="flex flex-col gap-1 text-amber-800">
            <p>
              {t(`${K}.goLive.bookings.notPlaced.${one(bookings.notPlaced.length)}`, {
                count: number(bookings.notPlaced.length),
              })}
            </p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {bookings.notPlaced.map((booking) => (
                <li key={booking.reference} className="[overflow-wrap:anywhere]">
                  {booking.reference} · {stayText(booking.checkIn, booking.checkOut, locale)}:{" "}
                  {reason(booking.reason)}
                </li>
              ))}
            </ul>
            {bookings.notPlaced.some(
              (booking) => booking.reason === "operational_inventory_unavailable",
            ) && <FixLink href="/calendar">{t("channelManager.problems.openCalendar")}</FixLink>}
          </div>
        )}
      </Row>
      <Row state={nightsState} title={t(`${K}.goLive.nights.title`)}>
        {availability.status === "pending" && running && availability.nights.total > 0 && (
          <p>
            {t(`${K}.goLive.nights.progress`, {
              done: number(availability.nights.done),
              total: number(availability.nights.total),
            })}
          </p>
        )}
        {availability.status === "ok" && (
          <p>
            {availability.through
              ? t(`${K}.goLive.nights.ok`, { date: longDate(availability.through, locale) })
              : t(`${K}.goLive.nights.okNoDate`)}
          </p>
        )}
        {availability.status === "mismatch" && (
          <p className="text-amber-800">
            {t(`${K}.goLive.nights.mismatch.${one(availability.mismatchedNights)}`, {
              count: number(availability.mismatchedNights),
            })}
          </p>
        )}
      </Row>
      <Row state={roomsState} title={t(`${K}.goLive.rooms.title`)}>
        <p>
          {t(`${K}.goLive.rooms.${rooms.notSold > 0 ? "countNotSold" : "count"}`, {
            matched: rooms.matched,
            total: rooms.onChannel,
            notSold: rooms.notSold,
          })}
        </p>
        {blockers.includes("matches_incomplete") && (
          <p className="text-amber-800">{t(`${K}.channel.refusal.matches_incomplete`)}</p>
        )}
      </Row>
      <Row state={priceState} title={t(`${K}.goLive.price.title`)}>
        {priceProblems.length > 0 ? (
          <div className="flex flex-col gap-1 text-amber-800 [overflow-wrap:anywhere]">
            {priceProblems.map((blocker) => (
              <p key={blocker}>{priceProblem[blocker]}</p>
            ))}
            <FixLink href="/rooms">{t(`${K}.checks.setPrices`)}</FixLink>
            {priceProblems.includes("offer_changed") && <ContactLink />}
          </div>
        ) : price ? (
          <p className="[overflow-wrap:anywhere]">
            {t(`${K}.goLive.price.example`, {
              room: price.roomTypeName,
              date: longDate(price.date, locale),
              guests: guests(price.adults),
              price: money(price.price, price.currency, locale),
              channel: name,
              // Channex adds the markup and doesn't say how it rounds.
              channelPrice: price.channelPriceExact
                ? money(price.channelPrice, price.currency, locale)
                : t(`${K}.goLive.price.about`, {
                    price: money(price.channelPrice, price.currency, locale),
                  }),
            })}
            {Number(price.markupPercent) > 0 &&
              ` ${t(`${K}.goLive.price.markup`, {
                markup: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
                  Number(price.markupPercent),
                ),
              })}`}
            {/* Channex converts to the channel's currency; unknown, it may. */}
            {price.channelCurrency !== price.currency &&
              ` ${
                price.channelCurrency
                  ? t(`${K}.goLive.price.converted`, {
                      channel: name,
                      currency: price.channelCurrency,
                    })
                  : t(`${K}.goLive.price.maybeConverted`, { channel: name })
              }`}
          </p>
        ) : (
          // A check that stopped (a failed step, a pause) never got to the price: the row says "not
          // checked yet".
          check.status === "done" &&
          !blockers.includes("check_failed") &&
          !blockers.includes("check_stopped") && <p>{t(`${K}.goLive.price.none`)}</p>
        )}
        {/* It doesn't block going live: the owner judges the number. */}
        {check.lowestPriceUnchecked && (
          <p className="text-amber-800 [overflow-wrap:anywhere]">
            {t(`${K}.goLive.price.unchecked`, lowPrice(check.lowestPriceUnchecked))}
          </p>
        )}
      </Row>
    </ul>
  );
}

const STATE_WORD = {
  done: "ok",
  running: "running",
  waiting: "waiting",
  stopped: "problem",
} as const;

function Row({ state, title, children }: { state: RowState; title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <li className="flex gap-3 border-b border-gray-100 py-3 last:border-b-0">
      <span aria-hidden="true" className="mt-px shrink-0">
        <StateIcon state={state} />
      </span>
      <div className="flex min-w-0 flex-col gap-1 text-[13px] leading-5 text-gray-600">
        <p
          className={`text-sm font-semibold leading-5 ${state === "waiting" ? "text-gray-400" : "text-gray-900"}`}
        >
          {title}
          <span className="sr-only">: {t(`${K}.goLive.state.${STATE_WORD[state]}`)}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

function FixLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="w-fit text-[13px] font-semibold leading-5 text-primary-600 hover:text-primary-700"
    >
      {children}
    </Link>
  );
}
