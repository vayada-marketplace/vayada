"use client";

import { ArrowPathIcon, ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import type {
  ChannelManagerOta,
  SelfServeRemove,
  SelfServeRemoveRefusal,
} from "@vayada/domain-pms-channex";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeBookingComCheckResponse,
  SelfServeChannel,
} from "@/services/channelManager/selfServe";

import { GoLive, type GoLiveActions } from "./SelfServeGoLive";
import { MatchRooms, type MatchActions } from "./SelfServeMatch";
import {
  ChannelProblem,
  ContactLink,
  K,
  Panel,
  Stepper,
  channelErrorKey,
  primaryButton,
  secondaryButton,
  useRefusal,
} from "./selfServeParts";

export { channelErrorKey };

/** What the owner's presses do; the page calls the API and keeps the channels it reads up to date. */
export type ChannelActions = MatchActions &
  GoLiveActions & {
    /** Reads the Booking.com hotel through Channex; changes nothing. */
    checkBookingCom: (hotelId: string) => Promise<SelfServeBookingComCheckResponse>;
    connectBookingCom: (hotelId: string) => Promise<void>;
    /** Airbnb's sign-in link; the channel reads `connecting` until Airbnb sends the owner back. */
    signInAirbnb: () => Promise<{ url: string; expiresAt: string }>;
    /** Runs the channel's stopped step again. */
    retry: (ota: ChannelManagerOta) => Promise<void>;
    /** Closes a selling channel for new bookings; nothing is deleted. */
    pause: (ota: ChannelManagerOta) => Promise<void>;
    /** Removes a connection that never went live, exactly the one the owner confirmed. */
    remove: (confirmed: SelfServeRemove) => Promise<void>;
  };

type Stage = "not_connected" | "connecting" | "connected";

type Chip = Stage | "checking" | "ready" | "going_live" | "live" | "pausing" | "paused";
/** The card's state word: a selling channel reads "Live" while its changes are checked. */
const chipOf = (channel: SelfServeChannel | undefined): Chip => {
  const stage = stageOf(channel);
  if (!channel || stage !== "connected") return stage;
  if (channel.phase === "pausing") return "pausing";
  if (channel.selling) return "live";
  if (channel.phase === "checking") return "checking";
  if (channel.phase === "ready_to_go_live") return "ready";
  if (channel.phase === "going_live") return "going_live";
  if (channel.phase === "paused") return "paused";
  return "connected";
};
const CHIP_STYLE: Record<Chip, string> = {
  not_connected: "bg-gray-100 text-gray-600",
  connecting: "bg-amber-50 text-amber-700",
  connected: "bg-green-50 text-green-700",
  checking: "bg-amber-50 text-amber-700",
  ready: "bg-green-50 text-green-700",
  going_live: "bg-amber-50 text-amber-700",
  live: "bg-green-50 text-green-700",
  pausing: "bg-amber-50 text-amber-700",
  paused: "bg-gray-100 text-gray-600",
};
const stageOf = (channel: SelfServeChannel | undefined): Stage =>
  !channel || channel.phase === "not_connected"
    ? "not_connected"
    : channel.phase === "connecting"
      ? "connecting"
      : "connected";

/** A screen opened from a channel card: 4 (match) or 5 (check and go live). */
export type ChannelScreen = Readonly<{ ota: ChannelManagerOta; screen: "match" | "goLive" }>;
type OpenScreen = (screen: ChannelScreen) => void;

/** Whether every channel room is matched or marked "Don't sell" (the check can start). */
const matchesComplete = (channel: SelfServeChannel) =>
  channel.rooms.onChannel > 0 &&
  channel.rooms.matched + channel.rooms.notSold === channel.rooms.onChannel;

/**
 * Screen 3: connect Booking.com (by hotel ID) and Airbnb (by signing in). Connecting doesn't sell: the
 * channel stays switched off in Channex until the owner goes live (screen 5). Staff see where each stands.
 * Screen 6 (`live`): the same cards once a channel has sold, above the page's other sections, with Pause.
 * The cards open screens 4 and 5 in their place; `onScreenChange` says when one is open.
 */
export function ConnectChannels({
  channels,
  owner,
  actions,
  live = false,
  onScreenChange,
}: {
  channels: readonly SelfServeChannel[];
  owner: boolean;
  actions: ChannelActions;
  live?: boolean;
  onScreenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<ChannelScreen | null>(null);
  const bookingCom = channels.find((channel) => channel.ota === "booking_com");
  const airbnb = channels.find((channel) => channel.ota === "airbnb");
  // Back from screen 4 or 5: focus returns to the button that opened it.
  const [returnTo, setReturnTo] = useState<ChannelScreen | null>(null);
  const openChannel = open ? channels.find((channel) => channel.ota === open.ota) : undefined;
  const isOpen = open !== null && stageOf(openChannel) === "connected";
  // A channel that is no longer connected closes its screen for good (it doesn't reopen if it comes back).
  useEffect(() => {
    if (open !== null && !isOpen) setOpen(null);
  }, [open, isOpen]);
  // The button took focus when the cards came back (a child's effect runs first): later remounts don't.
  useEffect(() => {
    if (returnTo !== null && open === null) setReturnTo(null);
  }, [returnTo, open]);
  useEffect(() => onScreenChange?.(isOpen), [isOpen, onScreenChange]);
  const back = () => {
    setReturnTo(open);
    setOpen(null);
  };
  if (open && isOpen && openChannel)
    return open.screen === "match" ? (
      <MatchRooms
        ota={open.ota}
        owner={owner}
        actions={actions}
        stepper={!live}
        onBack={back}
        onGoLive={() => setOpen({ ota: open.ota, screen: "goLive" })}
      />
    ) : (
      <GoLive
        channel={openChannel}
        owner={owner}
        actions={actions}
        stepper={!live}
        onRetry={() => actions.retry(open.ota)}
        onBack={back}
        onChangeMatches={() => setOpen({ ota: open.ota, screen: "match" })}
      />
    );
  const title = t(`${K}.${live ? "live" : "connect"}.title`);
  const focus = (ota: ChannelManagerOta) => (returnTo?.ota === ota ? returnTo.screen : null);
  return (
    <Panel label={title}>
      {!live && <Stepper current={2} />}
      <div className="flex flex-col gap-1.5">
        <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        {!live && <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.connect.body`)}</p>}
        {!owner && (
          <p className="text-sm leading-[22px] text-gray-600">
            {t(`${K}.${live ? "live" : "connect"}.ownerOnly`)}
          </p>
        )}
      </div>
      <BookingComCard
        channel={bookingCom}
        owner={owner}
        actions={actions}
        onOpen={setOpen}
        focus={focus("booking_com")}
      />
      <AirbnbCard
        channel={airbnb}
        owner={owner}
        actions={actions}
        onOpen={setOpen}
        focus={focus("airbnb")}
      />
      {owner && !live && (
        <p className="rounded-lg bg-gray-50 px-3 py-2.5 text-[13px] leading-5 text-gray-600">
          {t(`${K}.connect.otherManager`)}
        </p>
      )}
    </Panel>
  );
}

function ChannelCard({
  ota,
  channel,
  owner,
  actions,
  children,
}: {
  ota: ChannelManagerOta;
  channel: SelfServeChannel | undefined;
  owner: boolean;
  actions: ChannelActions;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const chip = chipOf(channel);
  const name = t(`channelManager.channels.${ota === "booking_com" ? "bookingCom" : "airbnb"}`);
  // Said only after the API answered that it's removed; the card is back at its start then.
  const [removed, setRemoved] = useState(false);
  const removedRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (chip !== "not_connected") setRemoved(false);
    else if (removed) removedRef.current?.focus();
  }, [chip, removed]);
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-lg border border-gray-200 p-4 sm:p-5"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm font-bold text-white ${
            ota === "booking_com" ? "bg-[#003580]" : "bg-[#FF385C]"
          }`}
        >
          {ota === "booking_com" ? "B." : "A"}
        </span>
        <h3 className="min-w-0 flex-1 text-[15px] font-semibold text-gray-900">{name}</h3>
        <span
          aria-live="polite"
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${CHIP_STYLE[chip]}`}
        >
          {t(`${K}.connect.state.${chip}`)}
        </span>
      </div>
      {children}
      {!owner && chip === "not_connected" && channel?.connectFailed && !channel.connectRefusal && (
        <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.connect.lastTry.staff`)}</p>
      )}
      {channel?.problem && (
        <ChannelProblem channel={channel} owner={owner} onRetry={() => actions.retry(ota)} />
      )}
      {removed && chip === "not_connected" && (
        <p
          ref={removedRef}
          tabIndex={-1}
          role="status"
          className="rounded-lg bg-gray-50 p-3 text-[13px] leading-5 text-gray-700 focus:outline-none"
        >
          {t(`${K}.remove.done`)}
          {ota === "booking_com" && ` ${t(`${K}.remove.doneAgain`)}`}
        </p>
      )}
      {owner && channel && (
        <RemoveConnection
          name={name}
          channel={channel}
          onRemove={async (confirmed) => {
            await actions.remove(confirmed);
            setRemoved(true);
          }}
        />
      )}
    </section>
  );
}

// The remove's own refusals (typed against the contract); the others are worded as for every channel press.
const REMOVE_REFUSALS: Record<
  Exclude<SelfServeRemoveRefusal, "channel_busy">,
  { contact: boolean }
> = {
  not_connected: { contact: false },
  confirmation_required: { contact: false },
  was_live: { contact: false },
  contact_support: { contact: true },
};

/**
 * Takes back a connection to the wrong hotel or account. Only before it ever went live (a channel that sold is
 * paused instead), and only after the owner confirmed which one: the question keeps what it was opened with,
 * for its words and for the request, so it never removes a connection made since in another tab.
 */
function RemoveConnection({
  name,
  channel,
  onRemove,
}: {
  name: string;
  channel: SelfServeChannel;
  onRemove: (confirmed: SelfServeRemove) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [asked, setAsked] = useState<SelfServeRemove | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useRefusal<{ key: string; contact: boolean }>(
    `${channel.connectedAt}:${channel.phase}`,
  );
  const questionId = useId();
  const question = useRef<HTMLParagraphElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (asked) question.current?.focus();
    else if (opened.current) removeButton.current?.focus();
    opened.current = asked !== null;
  }, [asked]);

  const { ota, otaPropertyId, connectedAt, phase } = channel;
  const removable =
    // An API that doesn't send it yet can't remove either.
    Boolean(connectedAt) &&
    channel.liveSince === null &&
    !channel.selling &&
    (phase === "connecting" ||
      phase === "matching" ||
      phase === "ready_to_go_live" ||
      // A go-live check that stopped with a problem, for example the channel gone from Channex: Retry would stop the
      // same way, and the matches can't be changed while it's checking (VAY-2658, #4632).
      (phase === "checking" && Boolean(channel.problem)));
  // Removed, or past removing (a check runs): an open question is over, it must not greet the next connection.
  useEffect(() => {
    if (!removable) setAsked(null);
  }, [removable]);
  const refusal = error && (
    <div role="alert" className="flex flex-col gap-1.5">
      <p className="text-[13px] leading-5 text-red-700">{t(error.key)}</p>
      {error.contact && <ContactLink />}
    </div>
  );
  // "That didn't work" beside a channel that moved is a lost answer: the card shows what happened.
  if (!removable) return error?.key === `${K}.error.other` ? null : refusal;

  const remove = async (confirmed: SelfServeRemove) => {
    setRemoving(true);
    setError(null);
    try {
      await onRemove(confirmed);
    } catch (failure) {
      const code =
        failure instanceof ApiErrorResponse
          ? (failure.data as { code?: unknown } | undefined)?.code
          : undefined;
      const own =
        typeof code === "string" && Object.prototype.hasOwnProperty.call(REMOVE_REFUSALS, code)
          ? REMOVE_REFUSALS[code as keyof typeof REMOVE_REFUSALS]
          : null;
      setError(
        own
          ? { key: `${K}.remove.refusal.${code}`, contact: own.contact }
          : // Not removed, or not known: never worded as done. The page reads the channels again.
            code === "channex_unavailable"
            ? { key: `${K}.remove.refusal.channex_unavailable`, contact: false }
            : { key: channelErrorKey(failure), contact: false },
      );
      // What's connected now isn't what was asked: the next question starts from it.
      if (code === "confirmation_required") setAsked(null);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t border-gray-100 pt-3">
      {asked ? (
        <div
          role="group"
          aria-labelledby={questionId}
          className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3"
        >
          <p
            id={questionId}
            ref={question}
            tabIndex={-1}
            className="text-[13px] leading-5 text-gray-800 focus:outline-none"
          >
            {asked.otaPropertyId
              ? t(`${K}.remove.confirmHotel`, { channel: name, id: asked.otaPropertyId })
              : t(`${K}.remove.confirmAccount`, { channel: name })}{" "}
            {t(`${K}.remove.consequence`)}
            {/* Airbnb can be switched off for new connections: no promise there. */}
            {asked.ota === "booking_com" && ` ${t(`${K}.remove.again`)}`}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => void remove(asked)}
              disabled={removing}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-red-300"
            >
              {removing && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {t(`${K}.remove.${removing ? "removing" : "yes"}`)}
            </button>
            <button
              type="button"
              onClick={() => {
                setAsked(null);
                setError(null);
              }}
              disabled={removing}
              className={secondaryButton}
            >
              {t(`${K}.remove.keep`)}
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={removeButton}
          type="button"
          onClick={() => {
            setError(null);
            if (connectedAt) setAsked({ ota, otaPropertyId, connectedAt });
          }}
          className="inline-flex w-fit items-center text-[13px] font-medium text-gray-500 underline decoration-gray-300 underline-offset-2 hover:text-gray-800"
        >
          {t(`${K}.remove.open`)}
        </button>
      )}
      {refusal}
    </div>
  );
}

// Why the last connect ended without a channel (typed against the contract), and whether only vayada can help.
const CONNECT_FAILURES: Record<
  NonNullable<SelfServeChannel["connectFailed"]>,
  { contact: boolean }
> = {
  hotel_id_in_use: { contact: true },
  channel_not_ours: { contact: true },
  channex_refused: { contact: true },
  sign_in_expired: { contact: false },
};

/** "The last try": the reason stays until the next connect, so it may be days old. */
function LastTry({ failure }: { failure: NonNullable<SelfServeChannel["connectFailed"]> }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-amber-50 p-3">
      <p className="text-[13px] leading-5 text-amber-900">{t(`${K}.connect.lastTry.${failure}`)}</p>
      {CONNECT_FAILURES[failure]?.contact && <ContactLink />}
    </div>
  );
}

function Plural({ kind, count }: { kind: "rooms" | "listings"; count: number }) {
  const { t } = useTranslation();
  return <>{t(`channelManager.channels.${kind}.${count === 1 ? "one" : "other"}`, { count })}</>;
}

function ConnectedDetail({
  channel,
  owner,
  actions,
  onOpen,
  focus,
}: {
  channel: SelfServeChannel;
  owner: boolean;
  actions: ChannelActions;
  onOpen: OpenScreen;
  focus: ChannelScreen["screen"] | null;
}) {
  const { t, locale } = useTranslation();
  const matchButton = useRef<HTMLButtonElement>(null);
  const goLiveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The button that opened the screen, or the other one when it's gone (gone live from screen 5).
    if (focus === "match") (matchButton.current ?? goLiveButton.current)?.focus();
    if (focus === "goLive") (goLiveButton.current ?? matchButton.current)?.focus();
  }, [focus]);
  const { ota, phase, problem, selling } = channel;
  const name = t(`channelManager.channels.${ota === "booking_com" ? "bookingCom" : "airbnb"}`);
  const count = channel.rooms.onChannel;
  const everLive = selling || channel.liveSince !== null;
  const markup = Number(channel.markupPercent);
  // The check opens once every room is decided, and stays open while it runs or waits to go live; a live
  // channel goes through it again for saved changes, a paused one to sell again.
  const showGoLive =
    phase === "checking" ||
    phase === "ready_to_go_live" ||
    phase === "going_live" ||
    phase === "paused" ||
    (phase === "matching" && matchesComplete(channel)) ||
    (phase === "live" && channel.changesPending);
  // While a check or the send runs, a save is refused (`channel_busy`): staff may still look.
  const showMatch =
    phase !== "pausing" && !(owner && (phase === "checking" || phase === "going_live"));
  const canPause = owner && selling && phase !== "going_live" && phase !== "pausing";
  const note = (() => {
    if (phase === "pausing") return problem ? null : t(`${K}.live.pausingBody`, { channel: name });
    // A stopped step says so in its problem card instead.
    if (
      selling &&
      !problem &&
      (phase === "checking" || phase === "ready_to_go_live" || phase === "going_live")
    )
      return t(`${K}.live.changing.${phase}`);
    if (phase === "paused") return t(`${K}.live.pausedBody`, { channel: name });
    if (channel.changesPending) return t(`${K}.live.changesPending`);
    return null;
  })();

  return (
    <div className="flex flex-col gap-1">
      <p className="text-[13px] leading-5 text-gray-700">
        {ota === "booking_com" && channel.otaPropertyId ? (
          t(`${K}.bookingCom.connected`, {
            id: channel.otaPropertyId,
            rooms: t(`channelManager.channels.rooms.${count === 1 ? "one" : "other"}`, { count }),
          })
        ) : (
          <>
            {channel.otaPropertyName && `${channel.otaPropertyName} · `}
            <Plural kind={ota === "booking_com" ? "rooms" : "listings"} count={count} />
          </>
        )}
        {everLive &&
          ` · ${
            markup > 0
              ? t(`${K}.match.price`, {
                  markup: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
                    markup,
                  ),
                })
              : t(`${K}.match.priceSame`)
          }`}
      </p>
      {note && <p className="text-[13px] leading-5 text-gray-600">{note}</p>}
      {!problem && (showGoLive || showMatch) && (
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {showGoLive && (
            <button
              ref={goLiveButton}
              type="button"
              onClick={() => onOpen({ ota, screen: "goLive" })}
              className={`${owner ? primaryButton : secondaryButton} w-full sm:w-fit`}
            >
              {t(`${K}.goLive.${owner ? "open" : "openStaff"}`)}
            </button>
          )}
          {showMatch && (
            <button
              ref={matchButton}
              type="button"
              onClick={() => onOpen({ ota, screen: "match" })}
              className={`${owner && !showGoLive ? primaryButton : secondaryButton} w-full sm:w-fit`}
            >
              {owner
                ? t(`${K}.${phase === "matching" ? "match.open" : "goLive.changeMatches"}`)
                : t(`${K}.match.openStaff`)}
            </button>
          )}
        </div>
      )}
      {owner && everLive && (
        <PauseSelling
          name={name}
          available={canPause}
          endsCheck={phase === "checking"}
          onPause={() => actions.pause(ota)}
        />
      )}
    </div>
  );
}

/** Pause, after the owner says so: the channel stops selling; bookings already made keep arriving. */
function PauseSelling({
  name,
  available,
  endsCheck,
  onPause,
}: {
  name: string;
  /** Selling, and not going live or pausing. Otherwise only a refusal's reason shows. */
  available: boolean;
  /** A check runs: pausing ends it. */
  endsCheck: boolean;
  onPause: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmId = useId();
  const question = useRef<HTMLParagraphElement>(null);
  const pauseButton = useRef<HTMLButtonElement>(null);
  // Focus follows the question and comes back to Pause when the owner keeps selling.
  const opened = useRef(false);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (opened.current) pauseButton.current?.focus();
    opened.current = asking;
  }, [asking]);
  // The channel moved (paused, going live): the question closes. A refusal's reason, set after the
  // channel was read again, stays until it can be paused again.
  useEffect(() => {
    setAsking(false);
    if (available) setError(null);
  }, [available]);
  const pause = async () => {
    setPausing(true);
    setError(null);
    try {
      await onPause();
    } catch (failure) {
      setError(channelErrorKey(failure));
    } finally {
      setPausing(false);
    }
  };
  if (!available)
    return error ? (
      <p role="alert" className="mt-2 text-[13px] leading-5 text-red-700">
        {t(error)}
      </p>
    ) : null;
  return (
    <div className="mt-2 flex flex-col gap-2">
      {asking ? (
        <div
          role="group"
          aria-labelledby={confirmId}
          className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3"
        >
          <p
            id={confirmId}
            ref={question}
            tabIndex={-1}
            className="text-[13px] leading-5 text-gray-800 focus:outline-none"
          >
            {t(`${K}.live.pauseConfirm`, { channel: name })}
            {endsCheck && ` ${t(`${K}.live.pauseEndsCheck`)}`}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => void pause()}
              disabled={pausing}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-red-300"
            >
              {pausing && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {t(`${K}.live.${pausing ? "pausing" : "pauseYes"}`)}
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(false);
                setError(null);
              }}
              disabled={pausing}
              className={secondaryButton}
            >
              {t(`${K}.live.keep`)}
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={pauseButton}
          type="button"
          onClick={() => setAsking(true)}
          className="inline-flex w-fit items-center text-[13px] font-semibold text-red-700 hover:text-red-800"
        >
          {t(`${K}.live.pause`)}
        </button>
      )}
      {error && (
        <p role="alert" className="text-[13px] leading-5 text-red-700">
          {t(error)}
        </p>
      )}
    </div>
  );
}

function BookingComCard({
  channel,
  owner,
  actions,
  onOpen,
  focus,
}: {
  channel: SelfServeChannel | undefined;
  owner: boolean;
  actions: ChannelActions;
  onOpen: OpenScreen;
  focus: ChannelScreen["screen"] | null;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const stage = stageOf(channel);
  const [hotelId, setHotelId] = useState("");
  const [found, setFound] = useState<SelfServeBookingComCheckResponse | null>(null);
  const [busy, setBusy] = useState<"check" | "connect" | null>(null);
  const [error, setError] = useRefusal(`${channel?.phase}:${channel?.problem}`);
  // Once a connect is on its way, the checked hotel is done with: when the channel comes back (the connect
  // failed, or a wrong hotel was removed), the form is empty, not one press away from the same hotel.
  useEffect(() => {
    if (stage === "not_connected") return;
    setFound(null);
    setHotelId("");
  }, [stage]);

  const id = hotelId.trim();
  const check = async () => {
    setBusy("check");
    setError(null);
    setFound(null);
    try {
      setFound(await actions.checkBookingCom(id));
    } catch (failure) {
      setError(channelErrorKey(failure));
    } finally {
      setBusy(null);
    }
  };
  const connect = async () => {
    setBusy("connect");
    setError(null);
    try {
      await actions.connectBookingCom(id);
    } catch (failure) {
      setFound(null);
      setError(channelErrorKey(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
    <ChannelCard ota="booking_com" channel={channel} owner={owner} actions={actions}>
      {stage === "connected" && channel && (
        <ConnectedDetail
          channel={channel}
          owner={owner}
          actions={actions}
          onOpen={onOpen}
          focus={focus}
        />
      )}
      {stage === "not_connected" && owner && channel?.connectFailed && !error && !found && (
        <LastTry failure={channel.connectFailed} />
      )}
      {stage === "not_connected" && owner && (
        <div className="flex flex-col gap-3">
          <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13px] leading-5 text-gray-700">
            <li>{t(`${K}.bookingCom.step1`)}</li>
            <li>{t(`${K}.bookingCom.step2`)}</li>
          </ol>
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              if (id && !busy) void check();
            }}
          >
            <div className="flex flex-col gap-1">
              <label htmlFor={inputId} className="text-[13px] font-semibold text-gray-700">
                {t(`${K}.bookingCom.hotelId`)}
              </label>
              <input
                id={inputId}
                aria-describedby={`${inputId}-hint${error ? ` ${inputId}-error` : ""}`}
                inputMode="numeric"
                autoComplete="off"
                value={hotelId}
                onChange={(event) => {
                  setHotelId(event.target.value);
                  setFound(null);
                  setError(null);
                }}
                className="h-10 w-full rounded-lg border border-gray-300 px-3 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 sm:w-44"
              />
            </div>
            <button type="submit" disabled={!id || busy !== null} className={secondaryButton}>
              {busy === "check" && (
                <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
              )}
              {t(`${K}.bookingCom.${busy === "check" ? "checking" : "check"}`)}
            </button>
          </form>
          <p id={`${inputId}-hint`} className="text-[13px] leading-5 text-gray-500">
            {t(`${K}.bookingCom.checkHint`)}
          </p>
          {found && (
            <div role="status" className="flex flex-col gap-3 rounded-lg bg-green-50 p-3">
              <p className="text-[13px] leading-5 text-green-800">
                {t(`${K}.bookingCom.found`, {
                  name: found.hotelName ?? found.hotelId,
                  rooms: t(`channelManager.channels.rooms.${found.rooms === 1 ? "one" : "other"}`, {
                    count: found.rooms,
                  }),
                  rates: t(`${K}.connect.rates.${found.rates === 1 ? "one" : "other"}`, {
                    count: found.rates,
                  }),
                })}
              </p>
              {found.roomNames.length > 0 && (
                <p className="text-[13px] leading-5 text-green-800">
                  {t(`${K}.bookingCom.foundRooms`, { names: found.roomNames.join(", ") })}
                </p>
              )}
              <button
                type="button"
                onClick={() => void connect()}
                disabled={busy !== null}
                className={`${primaryButton} w-full sm:w-fit`}
              >
                {busy === "connect" && (
                  <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
                )}
                {t(`${K}.bookingCom.${busy === "connect" ? "connecting" : "connect"}`)}
              </button>
            </div>
          )}
          {error && (
            <p id={`${inputId}-error`} role="alert" className="text-[13px] leading-5 text-red-700">
              {t(error)}
            </p>
          )}
        </div>
      )}
    </ChannelCard>
  );
}

function AirbnbCard({
  channel,
  owner,
  actions,
  onOpen,
  focus,
}: {
  channel: SelfServeChannel | undefined;
  owner: boolean;
  actions: ChannelActions;
  onOpen: OpenScreen;
  focus: ChannelScreen["screen"] | null;
}) {
  const { t } = useTranslation();
  const stage = stageOf(channel);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  // The browser didn't open the tab (a popup blocker): the owner opens the link below themselves.
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useRefusal(`${channel?.phase}:${channel?.problem}`);
  // Connecting Airbnb is switched off for now: the card says so instead of offering a press that's refused.
  const off = stage === "not_connected" ? (channel?.connectRefusal ?? null) : null;
  const linkUsable = link !== null && Date.parse(link.expiresAt) > Date.now();

  const signIn = async () => {
    // The tab opens inside the press (a tab opened after waiting for the API is blocked), and never gets
    // a handle back to this page.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setBlocked(!tab);
    setBusy(true);
    setError(null);
    try {
      const next = await actions.signInAirbnb();
      setLink(next);
      if (tab) tab.location.href = next.url;
    } catch (failure) {
      tab?.close();
      setError(channelErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  const signInButton = (again: boolean) => (
    <button
      type="button"
      onClick={() => void signIn()}
      disabled={busy}
      className={`${again ? secondaryButton : primaryButton} w-full sm:w-fit`}
    >
      {busy && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
      {t(`${K}.airbnb.${busy ? "signingIn" : again ? "signInAgain" : "signIn"}`)}
    </button>
  );

  return (
    <ChannelCard ota="airbnb" channel={channel} owner={owner} actions={actions}>
      {stage === "connected" && channel && (
        <ConnectedDetail
          channel={channel}
          owner={owner}
          actions={actions}
          onOpen={onOpen}
          focus={focus}
        />
      )}
      {off && (
        <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.channel.refusal.${off}`)}</p>
      )}
      {stage === "not_connected" && owner && !off && channel?.connectFailed && !error && (
        <LastTry failure={channel.connectFailed} />
      )}
      {stage === "not_connected" && owner && !off && (
        <div className="flex flex-col gap-3">
          <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.airbnb.body`)}</p>
          {signInButton(false)}
          <p className="text-[13px] leading-5 text-gray-500">{t(`${K}.airbnb.hint`)}</p>
        </div>
      )}
      {stage === "connecting" && owner && !channel?.problem && (
        <div className="flex flex-col gap-3">
          <p className="text-[13px] leading-5 text-gray-700">
            {t(`${K}.airbnb.${blocked && linkUsable ? "blocked" : "waiting"}`)}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            {linkUsable && link && (
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-fit items-center gap-1.5 text-[13px] font-semibold text-primary-600 hover:text-primary-700"
              >
                {t(`${K}.airbnb.openLink`)}
                <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-3.5 w-3.5" />
              </a>
            )}
            {signInButton(true)}
          </div>
        </div>
      )}
      {/* Refused because it's switched off: the line above says it already. */}
      {error && !off && (
        <p role="alert" className="text-[13px] leading-5 text-red-700">
          {t(error)}
        </p>
      )}
    </ChannelCard>
  );
}
