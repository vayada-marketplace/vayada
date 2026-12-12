"use client";

import { ArrowPathIcon, ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import type { ChannelManagerOta } from "@vayada/domain-pms-channex";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import type {
  SelfServeBookingComCheckResponse,
  SelfServeChannel,
} from "@/services/channelManager/selfServe";

import { MatchRooms, type MatchActions } from "./SelfServeMatch";
import {
  ContactLink,
  K,
  Panel,
  Stepper,
  channelErrorKey,
  primaryButton,
  secondaryButton,
} from "./selfServeParts";

export { channelErrorKey };

/** What the owner's presses do; the page calls the API and keeps the channels it reads up to date. */
export type ChannelActions = MatchActions & {
  /** Reads the Booking.com hotel through Channex; changes nothing. */
  checkBookingCom: (hotelId: string) => Promise<SelfServeBookingComCheckResponse>;
  connectBookingCom: (hotelId: string) => Promise<void>;
  /** Airbnb's sign-in link; the channel reads `connecting` until Airbnb sends the owner back. */
  signInAirbnb: () => Promise<{ url: string; expiresAt: string }>;
  /** Runs the channel's stopped step again. */
  retry: (ota: ChannelManagerOta) => Promise<void>;
};

type Stage = "not_connected" | "connecting" | "connected";
const stageOf = (channel: SelfServeChannel | undefined): Stage =>
  !channel || channel.phase === "not_connected"
    ? "not_connected"
    : channel.phase === "connecting"
      ? "connecting"
      : "connected";

/**
 * Screen 3: connect Booking.com (by hotel ID) and Airbnb (by signing in). Connecting doesn't sell: the
 * channel stays switched off in Channex until the owner goes live (screen 5). Staff see where each stands.
 */
export function ConnectChannels({
  channels,
  owner,
  actions,
}: {
  channels: readonly SelfServeChannel[];
  owner: boolean;
  actions: ChannelActions;
}) {
  const { t } = useTranslation();
  const [matchOta, setMatchOta] = useState<ChannelManagerOta | null>(null);
  const bookingCom = channels.find((channel) => channel.ota === "booking_com");
  const airbnb = channels.find((channel) => channel.ota === "airbnb");
  // Back from screen 4: focus returns to the button that opened it.
  const [returnTo, setReturnTo] = useState<ChannelManagerOta | null>(null);
  const matched = matchOta ? channels.find((channel) => channel.ota === matchOta) : undefined;
  const matchOpen = matchOta !== null && stageOf(matched) === "connected";
  // A channel that is no longer connected closes screen 4 for good (it doesn't reopen if it comes back).
  useEffect(() => {
    if (matchOta !== null && !matchOpen) setMatchOta(null);
  }, [matchOta, matchOpen]);
  // The button took focus when the cards came back (a child's effect runs first): later remounts don't.
  useEffect(() => {
    if (returnTo !== null && matchOta === null) setReturnTo(null);
  }, [returnTo, matchOta]);
  // Screen 4 for a connected channel; it closes by itself if the channel is no longer connected.
  if (matchOta && matchOpen)
    return (
      <MatchRooms
        ota={matchOta}
        owner={owner}
        actions={actions}
        onBack={() => {
          setReturnTo(matchOta);
          setMatchOta(null);
        }}
      />
    );
  return (
    <Panel label={t(`${K}.connect.title`)}>
      <Stepper current={2} />
      <div className="flex flex-col gap-1.5">
        <h2 className="text-lg font-semibold text-gray-900">{t(`${K}.connect.title`)}</h2>
        <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.connect.body`)}</p>
        {!owner && (
          <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.connect.ownerOnly`)}</p>
        )}
      </div>
      <BookingComCard
        channel={bookingCom}
        owner={owner}
        actions={actions}
        onMatch={setMatchOta}
        focusMatch={returnTo === "booking_com"}
      />
      <AirbnbCard
        channel={airbnb}
        owner={owner}
        actions={actions}
        onMatch={setMatchOta}
        focusMatch={returnTo === "airbnb"}
      />
      {owner && (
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
  const stage = stageOf(channel);
  const name = t(`channelManager.channels.${ota === "booking_com" ? "bookingCom" : "airbnb"}`);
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
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            stage === "connected"
              ? "bg-green-50 text-green-700"
              : stage === "connecting"
                ? "bg-amber-50 text-amber-700"
                : "bg-gray-100 text-gray-600"
          }`}
        >
          {t(`${K}.connect.state.${stage}`)}
        </span>
      </div>
      {children}
      {channel?.problem && (
        <ChannelProblem channel={channel} owner={owner} onRetry={() => actions.retry(ota)} />
      )}
    </section>
  );
}

/** A channel step that stopped: what happened in plain words, and Retry of that one step. */
function ChannelProblem({
  channel,
  owner,
  onRetry,
}: {
  channel: SelfServeChannel;
  owner: boolean;
  onRetry: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = `${K}.channel.problem.${channel.problem}`;
  const text = t(key) === key ? t(`${K}.channel.problem.unknown`) : t(key);
  useEffect(() => setError(null), [channel.phase, channel.problem]);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      await onRetry();
    } catch (failure) {
      setError(channelErrorKey(failure));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
    >
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold text-red-800">{t(`${K}.channel.stopped`)}</p>
        <p className="text-[13px] leading-5 text-red-800">{text}</p>
      </div>
      {owner ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <button
            type="button"
            onClick={() => void retry()}
            disabled={retrying}
            className={primaryButton}
          >
            {retrying && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {t(`${K}.setup.${retrying ? "retrying" : "retry"}`)}
          </button>
          <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.retryHint`)}</p>
        </div>
      ) : (
        <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.setup.askOwnerRetry`)}</p>
      )}
      {error && <p className="text-[13px] leading-5 text-red-700">{t(error)}</p>}
      <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.stillStuck`)}</p>
      <ContactLink />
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
  onMatch,
  focusMatch,
}: {
  channel: SelfServeChannel;
  owner: boolean;
  onMatch: (ota: ChannelManagerOta) => void;
  focusMatch: boolean;
}) {
  const { t } = useTranslation();
  const matchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusMatch) matchButton.current?.focus();
  }, [focusMatch]);
  const count = channel.rooms.onChannel;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[13px] leading-5 text-gray-700">
        {channel.ota === "booking_com" && channel.otaPropertyId ? (
          t(`${K}.bookingCom.connected`, {
            id: channel.otaPropertyId,
            rooms: t(`channelManager.channels.rooms.${count === 1 ? "one" : "other"}`, { count }),
          })
        ) : (
          <>
            {channel.otaPropertyName && `${channel.otaPropertyName} · `}
            <Plural kind={channel.ota === "booking_com" ? "rooms" : "listings"} count={count} />
          </>
        )}
      </p>
      {/* Screens 5–6 come later; until then the later phases only read "Connected". */}
      {channel.phase === "matching" && !channel.problem && (
        <button
          ref={matchButton}
          type="button"
          onClick={() => onMatch(channel.ota)}
          className={`${owner ? primaryButton : secondaryButton} mt-2 w-full sm:w-fit`}
        >
          {t(`${K}.match.${owner ? "open" : "openStaff"}`)}
        </button>
      )}
    </div>
  );
}

function BookingComCard({
  channel,
  owner,
  actions,
  onMatch,
  focusMatch,
}: {
  channel: SelfServeChannel | undefined;
  owner: boolean;
  actions: ChannelActions;
  onMatch: (ota: ChannelManagerOta) => void;
  focusMatch: boolean;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const stage = stageOf(channel);
  const [hotelId, setHotelId] = useState("");
  const [found, setFound] = useState<SelfServeBookingComCheckResponse | null>(null);
  const [busy, setBusy] = useState<"check" | "connect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [channel?.phase, channel?.problem]);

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
          onMatch={onMatch}
          focusMatch={focusMatch}
        />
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
                  name: found.hotelName,
                  rooms: t(`channelManager.channels.rooms.${found.rooms === 1 ? "one" : "other"}`, {
                    count: found.rooms,
                  }),
                  rates: t(`${K}.connect.rates.${found.rates === 1 ? "one" : "other"}`, {
                    count: found.rates,
                  }),
                })}
              </p>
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
  onMatch,
  focusMatch,
}: {
  channel: SelfServeChannel | undefined;
  owner: boolean;
  actions: ChannelActions;
  onMatch: (ota: ChannelManagerOta) => void;
  focusMatch: boolean;
}) {
  const { t } = useTranslation();
  const stage = stageOf(channel);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  // The browser didn't open the tab (a popup blocker): the owner opens the link below themselves.
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [channel?.phase, channel?.problem]);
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
          onMatch={onMatch}
          focusMatch={focusMatch}
        />
      )}
      {stage === "not_connected" && owner && (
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
      {error && (
        <p role="alert" className="text-[13px] leading-5 text-red-700">
          {t(error)}
        </p>
      )}
    </ChannelCard>
  );
}
