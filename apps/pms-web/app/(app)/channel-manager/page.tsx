"use client";

import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  ChannelManagerView,
  type SyncNowState,
} from "@/components/channel-manager/ChannelManagerView";
import {
  ConnectChannels,
  type ChannelActions,
} from "@/components/channel-manager/SelfServeConnect";
import {
  channelsMoving,
  mergeChannels,
  putChannel,
  type Channels,
} from "@/components/channel-manager/selfServeChannels";
import {
  SelfServeScreens,
  selfServeErrorKey,
  type AvailableReadiness,
} from "@/components/channel-manager/SelfServeScreens";
import { useTranslation } from "@/lib/i18n";
import { useHasPmsPermission } from "@/lib/settings/PmsAccessContext";
import { ApiErrorResponse } from "@/services/api/client";
import { resolveSelectedPmsPropertyId } from "@/services/api/pmsPropertyClient";
import {
  getChannelManagerView,
  getChannelSyncStatus,
  markChannelProblemSeen,
  retryChannelProblemImport,
  syncChannelPrices,
  type ChannelManagerView as View,
} from "@/services/channelManager";
import { rememberAirbnbSignIn } from "@/services/channelManager/airbnbSignIn";
import {
  checkBookingComHotel,
  connectBookingCom,
  getSelfServeChannels,
  getSelfServeGoLiveCheck,
  getSelfServeMatching,
  getSelfServeReadiness,
  getSelfServeSetup,
  goLiveSelfServeChannel,
  pauseSelfServeChannel,
  retrySelfServeChannel,
  retrySelfServeSetup,
  refreshSelfServeMatching,
  removeSelfServeChannel,
  saveSelfServeMatching,
  startAirbnbSignIn,
  startSelfServeGoLiveCheck,
  startSelfServeSetup,
  type SelfServeChannel,
  type SelfServeSetup,
} from "@/services/channelManager/selfServe";

/** VAY-2625: how long the page follows a Sync now it pressed before it falls back to the sync status it reads. */
const SYNC_FOLLOW_MS = 10 * 60_000;
/** VAY-2659: how often a running self-serve set-up is read again. */
const SETUP_POLL_MS = 10_000;
/** VAY-2659: how often the channels are read again while one is connecting or going live (contract: 3–5 s). */
const CHANNELS_POLL_MS = 4_000;

/** VAY-2659: present only where the API says self-serve is available for the hotel (today the pilot). */
type SelfServe = {
  readiness: AvailableReadiness;
  setup: SelfServeSetup | null;
  /** Read once the set-up is done; null before that and while the channel routes aren't there (404). */
  channels: Channels | null;
};

type State =
  | { kind: "loading" }
  | { kind: "forbidden" }
  | { kind: "error" }
  | {
      kind: "ready";
      propertyId: string;
      view: View;
      selfServe: SelfServe | null;
      /** VAY-2659: a connected hotel's self-serve couldn't be read: its sections show, with Try again. */
      selfServeFailed?: boolean;
    };

const notFound = (error: unknown) => error instanceof ApiErrorResponse && error.status === 404;

/** VAY-2659: the channels, once the set-up is done. A 404 (the channel routes aren't live yet) is null;
 * any other failure throws. */
async function readChannels(
  propertyId: string,
  setup: SelfServeSetup | null,
  signal?: AbortSignal,
): Promise<Channels | null> {
  if (setup?.status !== "done") return null;
  try {
    return await getSelfServeChannels(propertyId, signal);
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

/** VAY-2659: the set-up is done, but its channels couldn't be read (not a 404). */
class ChannelsUnread extends Error {
  constructor(readonly reason: unknown) {
    super("self-serve channels couldn't be read");
  }
}

/**
 * VAY-2659: self-serve as the page loads. Anything but a ready check that answers `available: true` (404
 * while switched off, `available: false` for every other hotel, an error) is null, and the page stays as it
 * was before self-serve. Once the ready check said available, a failed set-up read fails the load (Try
 * again) rather than showing today's page in the middle of a set-up.
 */
async function loadSelfServe(propertyId: string, signal?: AbortSignal): Promise<SelfServe | null> {
  const readiness = await getSelfServeReadiness(propertyId, signal).catch(() => null);
  if (readiness?.available !== true) return null;
  try {
    const setup = await getSelfServeSetup(propertyId, signal);
    const channels = await readChannels(propertyId, setup, signal).catch((error: unknown) => {
      throw new ChannelsUnread(error);
    });
    return { readiness, setup, channels };
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}

/** VAY-2659: screen 6, once a channel has sold: the channel cards above the page's other sections. */
function selfServeLive(state: State) {
  return Boolean(
    state.kind === "ready" &&
    state.selfServe?.channels?.channels.some(
      (channel) => channel.selling || channel.liveSince !== null,
    ),
  );
}

/** VAY-2659: whether the self-serve screens take the page (else it's the page as before self-serve). */
function showsSelfServe(state: State) {
  if (state.kind !== "ready" || !state.selfServe) return false;
  const connected =
    state.view.connection.status === "connected" || state.view.connection.status === "degraded";
  return Boolean(state.selfServe.setup) || !connected;
}

/**
 * VAY-2606: the Channel manager, view only. Account admins and staff with the Channel manager permission open it
 * for the hotels they work for; only account admins (pms.operations.manage) can mark a problem as seen.
 * VAY-2622: account admins and Rooms & Rates staff (pms.rooms_rates.manage) can Retry import a refused OTA booking.
 * VAY-2625: the same people can press Sync now (prices and availability) where it runs for the hotel.
 */
export default function ChannelManagerPage() {
  const { t } = useTranslation();
  const canMarkSeen = useHasPmsPermission("pms.operations.manage");
  const canEditRoomsRates = useHasPmsPermission("pms.rooms_rates.manage");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [markingSeen, setMarkingSeen] = useState<string | null>(null);
  const [markSeenFailed, setMarkSeenFailed] = useState(false);
  const [retryingImport, setRetryingImport] = useState<string | null>(null);
  const [retryImportError, setRetryImportError] = useState<string | null>(null);
  const [syncNow, setSyncNow] = useState<SyncNowState>("idle");
  const [syncOperation, setSyncOperation] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  // VAY-2659: screen 6 opened screen 4 or 5 in place of the page's sections.
  const [selfServeScreenOpen, setSelfServeScreenOpen] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const propertyId = await resolveSelectedPmsPropertyId("loading the Channel manager");
      const [view, selfServe] = await Promise.all([
        getChannelManagerView(propertyId, signal),
        loadSelfServe(propertyId, signal).then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ]);
      if (signal?.aborted) return;
      if (selfServe.ok) {
        setState({ kind: "ready", propertyId, view, selfServe: selfServe.value });
        return;
      }
      // A hotel whose set-up is done and that Channex already connects keeps its sections (problems,
      // Sync now) when its channels can't be read. Anything else, a set-up that can't be read included,
      // fails the load (Try again) rather than show the wrong page in the middle of a set-up.
      const connected =
        view.connection.status === "connected" || view.connection.status === "degraded";
      if (!(selfServe.error instanceof ChannelsUnread) || !connected)
        throw selfServe.error instanceof ChannelsUnread ? selfServe.error.reason : selfServe.error;
      setState({ kind: "ready", propertyId, view, selfServe: null, selfServeFailed: true });
    } catch (error) {
      if (signal?.aborted) return;
      setState(
        error instanceof ApiErrorResponse && (error.status === 401 || error.status === 403)
          ? { kind: "forbidden" }
          : { kind: "error" },
      );
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const markSeen = async (alertId: string) => {
    if (state.kind !== "ready") return;
    setMarkingSeen(alertId);
    setMarkSeenFailed(false);
    try {
      await markChannelProblemSeen(state.propertyId, alertId);
      await refresh(state.propertyId);
    } catch {
      setMarkSeenFailed(true);
    } finally {
      setMarkingSeen(null);
    }
  };

  // VAY-2622: reads the page again without replacing it with an error when that read fails.
  const refresh = useCallback(async (propertyId: string) => {
    try {
      const view = await getChannelManagerView(propertyId);
      setState((current) =>
        current.kind === "ready" && current.propertyId === propertyId
          ? { ...current, view }
          : { kind: "ready", propertyId, view, selfServe: null },
      );
    } catch {
      /* keep the page as it is; the next refresh or a reload shows the news */
    }
  }, []);

  // While a Retry import runs, look again every 10 s until it has finished (a failed look just
  // waits for the next one).
  const importRunning =
    state.kind === "ready" && state.view.problems.some((problem) => problem.recoveryRunning);
  // VAY-2625: a price sync queued or running (Sync now, joined, or scheduled) is followed the same way.
  const followingSync = syncNow === "running" || syncNow === "joined";
  const priceSyncRunning =
    state.kind === "ready" && (Boolean(state.view.sync.prices.run) || followingSync);
  const readyPropertyId = state.kind === "ready" ? state.propertyId : null;
  const selfServeShown = showsSelfServe(state);
  // Screen 6 moves the cards above today's sections, into another tree: a screen open on the cards
  // (unsaved matches, a check being followed) would be thrown away. The switch waits until it's closed.
  const [liveLayout, setLiveLayout] = useState(false);
  const liveShown = selfServeShown && selfServeLive(state) && (liveLayout || !selfServeScreenOpen);
  if (liveShown !== liveLayout) setLiveLayout(liveShown);
  // Screen 6 shows the page's sections as they are now: the view read before going live (or before the
  // set-up) says nothing of the send. Read it again each time a channel starts or stops selling.
  const sellingKey =
    state.kind === "ready" && selfServeShown && state.selfServe?.channels
      ? state.selfServe.channels.channels
          .filter((channel) => channel.selling)
          .map((channel) => channel.ota)
          .join(",")
      : null;
  const shownSelling = useRef<string | null>(null);
  useEffect(() => {
    const before = shownSelling.current;
    shownSelling.current = sellingKey;
    // Not on a fresh look (the page load just read the view), only on a change seen after it.
    if (before === null || sellingKey === null || before === sellingKey || !readyPropertyId) return;
    void refresh(readyPropertyId);
  }, [sellingKey, readyPropertyId, refresh]);
  // The page's own sections show without self-serve, and below the cards on screen 6.
  const sectionsShown = !selfServeShown || liveShown;
  useEffect(() => {
    if ((!importRunning && !priceSyncRunning) || !readyPropertyId || !sectionsShown) return;
    const timer = setInterval(() => void refresh(readyPropertyId), 10_000);
    return () => clearInterval(timer);
  }, [importRunning, priceSyncRunning, readyPropertyId, sectionsShown, refresh]);

  // VAY-2625: the sync this page pressed (or joined) is followed by its own operation, as the bell's Retry sync
  // does: other syncs (scheduled, restrictions) change the page's status too, so the page alone can't tell how
  // this one ended. A failed look waits for the next one; an operation that is gone counts as failed. After
  // 10 minutes the page stops following and shows the sync status as it reads it.
  useEffect(() => {
    if (!followingSync || !syncOperation || !readyPropertyId) return;
    let stopped = false;
    const until = Date.now() + SYNC_FOLLOW_MS;
    const timer = setInterval(() => {
      void getChannelSyncStatus(readyPropertyId, syncOperation)
        .catch((error: unknown) =>
          error instanceof ApiErrorResponse && error.status === 404 ? ("failed" as const) : null,
        )
        .then((status) => {
          if (stopped || status === null) return;
          if (status === "running") {
            if (Date.now() > until) setSyncNow("idle");
            return;
          }
          setSyncNow(status === "succeeded" ? "done" : "failed");
          void refresh(readyPropertyId);
        });
    }, 10_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [followingSync, syncOperation, readyPropertyId, refresh]);

  const pressSyncNow = async () => {
    if (state.kind !== "ready") return;
    setSyncNow("sending");
    try {
      const operation = await syncChannelPrices(state.propertyId);
      setSyncOperation(operation.operationId);
      setSyncNow(operation.joined ? "joined" : "running");
    } catch {
      setSyncNow("notStarted");
    }
    await refresh(state.propertyId);
  };

  const retryImport = async (alertId: string, round: number) => {
    if (state.kind !== "ready") return;
    setRetryingImport(alertId);
    setRetryImportError(null);
    try {
      await retryChannelProblemImport(state.propertyId, alertId, round);
    } catch (error) {
      const code =
        error instanceof ApiErrorResponse
          ? (error.data as { code?: unknown } | undefined)?.code
          : undefined;
      setRetryImportError(
        code === "recovery_limit_reached" || code === "invalid_recovery_round"
          ? "channelManager.problems.retryImportLimit"
          : "channelManager.problems.retryImportError",
      );
    }
    // Either way the problem may have changed (queued, resolved, or used up): show it as it is now.
    await refresh(state.propertyId);
    setRetryingImport(null);
  };

  // VAY-2659: reads self-serve again (after a refused Start or Retry, the hotel may have moved on). Only the
  // API's own answer (not available, 404) takes the screens away; a failed read keeps them as they are.
  const refreshSelfServe = useCallback(async (propertyId: string) => {
    let selfServe: SelfServe | null = null;
    try {
      const readiness = await getSelfServeReadiness(propertyId);
      if (readiness?.available === true) {
        const setup = await getSelfServeSetup(propertyId);
        selfServe = { readiness, setup, channels: await readChannels(propertyId, setup) };
      }
    } catch (error) {
      if (!notFound(error)) return;
      selfServe = null;
    }
    setState((current) =>
      current.kind === "ready" && current.propertyId === propertyId
        ? { ...current, selfServe }
        : current,
    );
  }, []);

  // VAY-2659: a running set-up is read again every 10 s; a failed look waits for the next one. The look
  // that finds it done also reads the channels (screen 3), and counts only if both answered.
  const setupRunning = state.kind === "ready" && state.selfServe?.setup?.status === "running";
  useEffect(() => {
    if (!setupRunning || !readyPropertyId) return;
    let stopped = false;
    const timer = setInterval(() => {
      void getSelfServeSetup(readyPropertyId)
        .then(async (setup) => ({ setup, channels: await readChannels(readyPropertyId, setup) }))
        .then(({ setup, channels }) => {
          if (stopped) return;
          setState((current) =>
            current.kind === "ready" && current.propertyId === readyPropertyId && current.selfServe
              ? { ...current, selfServe: { ...current.selfServe, setup, channels } }
              : current,
          );
        })
        // Switched off (404): the page goes back to how it was; any other failure waits for the next look.
        .catch((error: unknown) => {
          if (stopped || !notFound(error)) return;
          setState((current) =>
            current.kind === "ready" && current.propertyId === readyPropertyId
              ? { ...current, selfServe: null }
              : current,
          );
        });
    }, SETUP_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [setupRunning, readyPropertyId]);

  // VAY-2659: the channels as the API reads them now (after a press, or while one is connecting).
  const setChannels = useCallback(
    (propertyId: string, update: (channels: Channels) => Channels) =>
      setState((current) =>
        current.kind === "ready" && current.propertyId === propertyId && current.selfServe?.channels
          ? {
              ...current,
              selfServe: { ...current.selfServe, channels: update(current.selfServe.channels) },
            }
          : current,
      ),
    [],
  );
  const rereadChannels = useCallback(
    async (propertyId: string) => {
      try {
        const channels = await getSelfServeChannels(propertyId);
        setChannels(propertyId, (current) => mergeChannels(current, channels));
      } catch (error) {
        // Switched off (404): the page goes back to how it was; any other failure waits for the next look.
        if (!notFound(error)) return;
        setState((current) =>
          current.kind === "ready" && current.propertyId === propertyId
            ? { ...current, selfServe: null }
            : current,
        );
      }
    },
    [setChannels],
  );

  // VAY-2659: a channel that is connecting (Booking.com being created, or Airbnb's sign-in not back yet) or
  // going live, with no stopped step, is read again every 4 s while the page is in view, and at once when
  // it comes back into view (the owner signs in to Airbnb in another tab).
  // A go-live check left running (screen 5 closed) is followed the same way, so its card moves on.
  const moving =
    state.kind === "ready" &&
    (channelsMoving(state.selfServe?.channels ?? null) ||
      Boolean(
        state.selfServe?.channels?.channels.some(
          (channel) => channel.phase === "checking" && !channel.problem,
        ),
      ));
  useEffect(() => {
    if (!moving || !readyPropertyId) return;
    const look = () => {
      if (document.visibilityState === "visible") void rereadChannels(readyPropertyId);
    };
    const timer = setInterval(look, CHANNELS_POLL_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [moving, readyPropertyId, rereadChannels]);

  function channelActionsFor(propertyId: string): ChannelActions {
    const put = (channel: SelfServeChannel) =>
      setChannels(propertyId, (current) => putChannel(current, channel));
    // A refused press may mean the channel moved on (connected meanwhile, a step running): show it as it is.
    const orReread = async <T,>(press: () => Promise<T>) => {
      try {
        return await press();
      } catch (error) {
        await rereadChannels(propertyId);
        throw error;
      }
    };
    return {
      checkBookingCom: (hotelId) => checkBookingComHotel(propertyId, hotelId),
      connectBookingCom: (hotelId) =>
        orReread(async () => put(await connectBookingCom(propertyId, hotelId))),
      signInAirbnb: () =>
        orReread(async () => {
          const link = await startAirbnbSignIn(propertyId);
          rememberAirbnbSignIn(link.attemptId, propertyId, link.expiresAt);
          void rereadChannels(propertyId);
          return link;
        }),
      retry: (ota) => orReread(async () => put(await retrySelfServeChannel(propertyId, ota))),
      // A refused read may mean self-serve went away (404): the re-read takes the page back then. A read
      // the screen cancelled (Back while loading) says nothing about the channels.
      getMatching: async (ota, signal) => {
        try {
          return await getSelfServeMatching(propertyId, ota, signal);
        } catch (error) {
          if (!signal?.aborted) await rereadChannels(propertyId);
          throw error;
        }
      },
      // A save bumps the channel (updatedAt); a refusal may mean it moved on (a go-live check running).
      saveMatching: (ota, update) =>
        orReread(async () => {
          const matching = await saveSelfServeMatching(propertyId, ota, update);
          void rereadChannels(propertyId);
          return matching;
        }),
      // Reading the rooms again takes a passed check back, like a save.
      refreshMatching: (ota) =>
        orReread(async () => {
          const matching = await refreshSelfServeMatching(propertyId, ota);
          void rereadChannels(propertyId);
          return matching;
        }),
      // Screen 5. A failed read may mean self-serve went away, like the matching read.
      getCheck: async (ota, signal) => {
        try {
          return await getSelfServeGoLiveCheck(propertyId, ota, signal);
        } catch (error) {
          if (!signal?.aborted) await rereadChannels(propertyId);
          throw error;
        }
      },
      // The check moves the channel to `checking`.
      startCheck: (ota) =>
        orReread(async () => {
          const check = await startSelfServeGoLiveCheck(propertyId, ota);
          void rereadChannels(propertyId);
          return check;
        }),
      goLive: (ota, checkId) =>
        orReread(async () => put(await goLiveSelfServeChannel(propertyId, ota, checkId))),
      refreshChannels: () => rereadChannels(propertyId),
      // Screen 6.
      pause: (ota) => orReread(async () => put(await pauseSelfServeChannel(propertyId, ota))),
      remove: (confirmed) =>
        orReread(async () => put(await removeSelfServeChannel(propertyId, confirmed))),
    };
  }

  const channelActions: ChannelActions | null =
    state.kind === "ready" ? channelActionsFor(state.propertyId) : null;

  // VAY-2659: a Start or Retry message is about the set-up as it was; once the set-up moves on, it goes.
  const setupKey =
    state.kind === "ready" && state.selfServe?.setup
      ? [
          state.selfServe.setup.step,
          state.selfServe.setup.status,
          state.selfServe.setup.attempt,
          state.selfServe.setup.failureCode,
        ].join(":")
      : null;
  useEffect(() => {
    setStartError(null);
    setRetryError(null);
  }, [setupKey]);

  const pressStart = async () => {
    if (state.kind !== "ready" || !state.selfServe) return;
    const { propertyId } = state;
    setStarting(true);
    setStartError(null);
    try {
      const setup = await startSelfServeSetup(propertyId);
      setState((current) =>
        current.kind === "ready" && current.propertyId === propertyId && current.selfServe
          ? { ...current, selfServe: { ...current.selfServe, setup } }
          : current,
      );
    } catch (error) {
      setStartError(selfServeErrorKey(error));
      await refreshSelfServe(propertyId);
    } finally {
      setStarting(false);
    }
  };

  const pressRetry = async () => {
    if (state.kind !== "ready" || !state.selfServe) return;
    const { propertyId } = state;
    setRetrying(true);
    setRetryError(null);
    try {
      const setup = await retrySelfServeSetup(propertyId);
      setState((current) =>
        current.kind === "ready" && current.propertyId === propertyId && current.selfServe
          ? { ...current, selfServe: { ...current.selfServe, setup } }
          : current,
      );
    } catch (error) {
      setRetryError(selfServeErrorKey(error));
      await refreshSelfServe(propertyId);
    } finally {
      setRetrying(false);
    }
  };

  if (state.kind === "loading")
    return (
      <div className="p-4 md:p-6" role="status" aria-label={t("channelManager.loading")}>
        <div className="flex max-w-[1080px] animate-pulse flex-col gap-5">
          <div className="h-7 w-48 rounded bg-gray-200" />
          <div className="h-4 w-96 max-w-full rounded bg-gray-100" />
          <div className="h-48 rounded-xl bg-white" />
          <div className="h-48 rounded-xl bg-white" />
        </div>
      </div>
    );

  if (state.kind !== "ready")
    return (
      <div className="p-4 md:p-6">
        <h1 className="text-xl font-bold text-gray-900">{t("channelManager.title")}</h1>
        <div
          className="mt-5 max-w-[640px] rounded-xl border border-gray-200 bg-white p-6"
          role="alert"
        >
          <ExclamationTriangleIcon aria-hidden="true" className="h-6 w-6 text-amber-600" />
          <p className="mt-3 text-sm leading-[22px] text-gray-700">
            {t(
              state.kind === "forbidden" ? "channelManager.forbidden" : "channelManager.loadError",
            )}
          </p>
          {state.kind === "error" && (
            <button
              type="button"
              onClick={() => {
                setState({ kind: "loading" });
                void load();
              }}
              className="mt-4 inline-flex h-9 items-center rounded-lg bg-gray-900 px-3.5 text-[13px] font-semibold text-white hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2"
            >
              {t("channelManager.retry")}
            </button>
          )}
        </div>
      </div>
    );

  // VAY-2659: the self-serve screens take the page only for a hotel self-serve is available to, once it has
  // started, or while it isn't connected yet; every other hotel sees the page as before.
  const { selfServe } = state;
  if (selfServe && selfServeShown && !(liveShown && selfServe.channels && channelActions))
    return (
      <SelfServeScreens
        readiness={selfServe.readiness}
        setup={selfServe.setup}
        starting={starting}
        startError={startError}
        onStart={() => void pressStart()}
        retrying={retrying}
        retryError={retryError}
        onRetry={() => void pressRetry()}
        channels={selfServe.channels}
        channelActions={channelActions}
        onScreenChange={setSelfServeScreenOpen}
      />
    );

  const liveChannels =
    liveShown && selfServe?.channels && channelActions ? selfServe.channels : null;
  return (
    <ChannelManagerView
      top={
        state.selfServeFailed ? (
          <div
            role="alert"
            className="flex w-full max-w-[720px] flex-col gap-3 rounded-xl border border-amber-200 bg-white p-5"
          >
            <p className="text-sm leading-[22px] text-gray-700">
              {t("channelManager.selfServe.live.loadError")}
            </p>
            <button
              type="button"
              onClick={() => {
                setState({ kind: "loading" });
                void load();
              }}
              className="inline-flex h-9 w-fit items-center rounded-lg border border-gray-300 bg-white px-3.5 text-[13px] font-semibold text-gray-900 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2"
            >
              {t("channelManager.retry")}
            </button>
          </div>
        ) : liveChannels && channelActions ? (
          <ConnectChannels
            live
            channels={liveChannels.channels}
            owner={liveChannels.owner}
            actions={channelActions}
            onScreenChange={setSelfServeScreenOpen}
          />
        ) : undefined
      }
      topOnly={Boolean(liveChannels) && selfServeScreenOpen}
      hideChannels={Boolean(liveChannels)}
      view={state.view}
      canMarkSeen={canMarkSeen}
      markingSeen={markingSeen}
      markSeenFailed={markSeenFailed}
      onMarkSeen={(alertId) => void markSeen(alertId)}
      canRetryImport={canMarkSeen || canEditRoomsRates}
      retryingImport={retryingImport}
      retryImportError={retryImportError}
      onRetryImport={(alertId, round) => void retryImport(alertId, round)}
      canSyncNow={
        (canMarkSeen || canEditRoomsRates) && state.view.sync.prices.syncNowAvailable === true
      }
      syncNow={syncNow}
      onSyncNow={() => void pressSyncNow()}
    />
  );
}
