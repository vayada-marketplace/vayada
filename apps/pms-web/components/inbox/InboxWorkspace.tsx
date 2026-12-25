"use client";
import { formatTimezoneLabel } from "@/lib/timezoneLabel";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  DocumentDuplicateIcon,
  EllipsisHorizontalIcon,
  EnvelopeIcon,
  FlagIcon,
  FunnelIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  PaperAirplaneIcon,
  PaperClipIcon,
  PlusIcon,
  SparklesIcon,
  UserIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  type ChangeEvent,
  forwardRef,
  type ForwardedRef,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import Modal from "@/components/Modal";
import { PageHeader } from "@/components/layout/PageHeader";
import { cn } from "@/lib/utils";
import { useCanReadPropertyProfile, useHasPmsPermission } from "@/lib/settings/PmsAccessContext";
import { bookingSettlementLabel } from "@/components/bookings/BookingStaySummary";
import { bookingsService, type Booking } from "@/services/bookings";
import { settingsService } from "@/services/settings";
import { DEFAULT_CHECKIN_SETTINGS } from "@/lib/settings/checkinSettings";
import { getPmsStaffRoster, type PmsStaffMember } from "@/services/api/pmsStaffClient";
import {
  getPmsPropertyProfile,
  resolveSelectedPmsPropertyId,
} from "@/services/api/pmsPropertyClient";
import { getAuthSessionUser } from "@/services/auth/sessionStore";
import {
  inboxError,
  messagingService,
  type InboxAssistanceResponse,
  type InboxAttentionState,
  type InboxChannel,
  type InboxDirectBooking,
  type InboxMessage,
  type InboxQuickReply,
  type InboxReplyDraft,
  type InboxThread,
  type InboxThreadDetailResponse,
  type InboxTimelineItem,
} from "@/services/messaging";
import {
  type PmsInboxAttachmentUploadResult,
  uploadPmsInboxAttachment,
} from "@/services/platform-media";

import {
  formatFileSize,
  formatInboxCalendarDay,
  formatInboxDate,
  formatInboxDateTime,
  formatInboxDay,
  formatInboxStayDates,
  formatInboxTime,
  formatPropertyDateTimeInput,
  inboxContextLabel,
  inboxDateLocale,
  inboxFoldsMessage,
  inboxGuestName,
  inboxPreview,
  inboxRouteLabel,
  inboxRowStatus,
  inboxSourceBadge,
  inboxSourceLabel,
  inboxStayLabel,
  inboxSubtitle,
  inboxStayStatus,
  inboxWait,
  inboxChannelFilterValue,
  nextDay,
  propertyToday,
  type InboxStayStatus,
  INBOX_CHANNELS,
  INSTAGRAM_INBOX_URL,
  instagramProfileUrl,
  propertyLocalDateTimeToIso,
} from "./inboxFormat";
import { useTranslation } from "@/lib/i18n";
import { localizedErrorText } from "@/lib/i18n/localizedErrorText";

type ComposerMode = "reply" | "note";
type Draft = {
  reply: string;
  note: string;
  attachments: PmsInboxAttachmentUploadResult[];
  assisted: InboxAssistanceResponse | null;
  /** VAY-2527: the AI app's saved draft this box holds, until it is sent or discarded. */
  aiDraft: InboxReplyDraft | null;
  /** The AI draft the person emptied the box of: it doesn't come back by itself. */
  dismissedAiDraftId?: string;
};
type Drafts = Record<string, Draft>;
type Toast = { threadId: string; version: number; guestName: string };

const EMPTY_DRAFT: Draft = {
  reply: "",
  note: "",
  attachments: [],
  assisted: null,
  aiDraft: null,
};
/** VAY-2650: the list's tabs (pick F1: "Snooze" makes a conversation "Snoozed"). */
const INBOX_TABS: Array<{ value: InboxAttentionState; labelKey: string }> = [
  { value: "needs_attention", labelKey: "inbox.tabNeedsReply" },
  { value: "follow_up", labelKey: "inbox.tabSnoozed" },
  { value: "done", labelKey: "inbox.tabDone" },
];

type AttentionCounts = { needsAttention: number; followUp: number };
/** A Snooze menu choice: when, as the follow-up dialog's property-local "YYYY-MM-DDTHH:mm". */
type SnoozeOption = { labelKey: string; value: string; when: string };
/** The guest panel's reads for a linked booking: its payment line and the check-in staff note. */
type GuestPanelData = { bookingId: string; booking: Booking | null; checkInNote: string | null };

/**
 * VAY-2650 (pick E1): Draft reply, Translate and Summarise stay hidden until the Inbox's AI is
 * switched on (VAY-2505); today they only answer "unavailable". Drafts an AI app saves still show.
 */
const INBOX_AI_ASSISTANCE = false;

const ASSISTANCE_LANGUAGES = [
  { value: "English", labelKey: "inbox.languageEnglish" },
  { value: "German", labelKey: "inbox.languageGerman" },
  { value: "Spanish", labelKey: "inbox.languageSpanish" },
  { value: "French", labelKey: "inbox.languageFrench" },
  { value: "Italian", labelKey: "inbox.languageItalian" },
  { value: "Dutch", labelKey: "inbox.languageDutch" },
  { value: "Indonesian", labelKey: "inbox.languageIndonesian" },
] as const;

export default function InboxWorkspace() {
  const { t } = useTranslation();
  const canReadProfile = useCanReadPropertyProfile();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const attentionState = parseAttentionState(searchParams.get("attentionState"));
  const unreadOnly = searchParams.get("unread") === "true";
  const channel = inboxChannelFilterValue(searchParams.get("channel"));
  const assignee = searchParams.get("assignee") || "";
  const selectedThreadId = searchParams.get("thread");
  const bookingFromUrl = searchParams.get("booking");

  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listAppending, setListAppending] = useState(false);
  const [listError, setListError] = useState<ReturnType<typeof inboxError> | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [search, setSearch] = useState("");
  const [serverSearch, setServerSearch] = useState("");
  const [reloadList, setReloadList] = useState(0);
  const [reloadCapabilities, setReloadCapabilities] = useState(0);

  const [detail, setDetail] = useState<InboxThreadDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ReturnType<typeof inboxError> | null>(null);
  const [earlierLoading, setEarlierLoading] = useState(false);
  const [canReply, setCanReply] = useState<boolean | null>(null);
  const [staff, setStaff] = useState<PmsStaffMember[]>([]);
  const [quickReplies, setQuickReplies] = useState<InboxQuickReply[]>([]);
  const [propertyTimezone, setPropertyTimezone] = useState(browserTimeZone);
  const [currentUserEmail, setCurrentUserEmail] = useState("");

  const [composerMode, setComposerMode] = useState<ComposerMode>("reply");
  const [drafts, setDrafts] = useState<Drafts>({});
  const [composerBusy, setComposerBusy] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [summary, setSummary] = useState<InboxAssistanceResponse | null>(null);
  const [translations, setTranslations] = useState<Record<string, InboxAssistanceResponse>>({});
  const [assistBusy, setAssistBusy] = useState<string | null>(null);
  const [assistLanguage, setAssistLanguage] = useState("English");

  const [contextOpen, setContextOpen] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [preapprovalReview, setPreapprovalReview] = useState<InboxThreadDetailResponse | null>(
    null,
  );
  const [followUpAt, setFollowUpAt] = useState(() => defaultFollowUpTime(browserTimeZone()));
  const [quickManagerOpen, setQuickManagerOpen] = useState(false);
  const [directOpen, setDirectOpen] = useState(false);
  const [directBookings, setDirectBookings] = useState<InboxDirectBooking[]>([]);
  const [directBookingId, setDirectBookingId] = useState("");
  const [directLoading, setDirectLoading] = useState(false);
  const [directError, setDirectError] = useState<string | null>(null);
  const [providerActionPendingThreads, setProviderActionPendingThreads] = useState<Set<string>>(
    () => new Set(),
  );
  const [mutationBusy, setMutationBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // VAY-2650: the Needs reply and Snoozed tabs' counts; null until an API sends them.
  const [attentionCounts, setAttentionCounts] = useState<AttentionCounts | null>(null);
  // VAY-2745: the page subtitle's unread conversations, the same number as the menu's Inbox badge.
  const [unreadConversations, setUnreadConversations] = useState<number | null>(null);
  const [countsReload, setCountsReload] = useState(0);

  const queueRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnFocusThreadId = useRef<string | null>(null);
  const restoreQueueFocus = useRef(false);
  const markedReadBoundary = useRef<string | null>(null);
  const listRequestSequence = useRef(0);
  const firstPageThreadIds = useRef<Set<string>>(new Set());
  const hasAppendedThreadPages = useRef(false);
  const detailRequestSequence = useRef(0);
  const capabilityRequestSequence = useRef(0);
  const directRequestSequence = useRef(0);
  const attachmentUploadInFlight = useRef(false);
  const mutationInFlight = useRef(false);
  const selectedThreadIdRef = useRef(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;

  const draft = selectedThreadId ? (drafts[selectedThreadId] ?? EMPTY_DRAFT) : EMPTY_DRAFT;
  const activeDetail = detail?.thread.id === selectedThreadId ? detail : null;
  // VAY-2650: the guest panel reads the linked booking (its payment line) and its check-in
  // registrations (the staff note, pick H1, read-only here), once per opened booking, and only
  // while the panel shows: beside the conversation from 1280px, or opened below that.
  const canReadReservations = useHasPmsPermission("pms.reservation.read");
  const panelBeside = usePanelBeside();
  const panelShown = panelBeside || contextOpen;
  const panelContext = activeDetail?.thread.conversationContext;
  const panelBookingId = panelContext?.state === "linked" ? panelContext.bookingId : null;
  const [panelData, setPanelData] = useState<GuestPanelData | null>(null);
  const loadedPanelBookingId = panelData?.bookingId ?? null;
  useEffect(() => {
    if (!panelBookingId || !canReadReservations || !panelShown) return;
    if (loadedPanelBookingId === panelBookingId) return;
    let cancelled = false;
    void Promise.allSettled([
      bookingsService.get(panelBookingId),
      bookingsService.listGuestRegistrations(panelBookingId),
      // Settings → Check-in can switch the staff note off; its defaults when unreadable.
      settingsService
        .getCheckinSettings()
        .then((response) => response.settings)
        .catch(() => DEFAULT_CHECKIN_SETTINGS),
    ]).then(([booking, registrations, settings]) => {
      if (cancelled) return;
      const read = registrations.status === "fulfilled" ? registrations.value : null;
      const holder =
        read?.guests.find((guest) => guest.role === "booker") ??
        read?.guests.find((guest) => guest.role === "primary_guest");
      const notesOn = settings.status === "fulfilled" ? settings.value.guestNotes : true;
      setPanelData({
        bookingId: panelBookingId,
        booking: booking.status === "fulfilled" ? booking.value : null,
        // As at check-in: the note shows to staff who may see the guest's ID details, when the
        // hotel keeps notes on.
        checkInNote: read?.canReadIdentity && notesOn ? (holder?.staffNotes?.trim() ?? "") : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [canReadReservations, loadedPanelBookingId, panelBookingId, panelShown]);
  const guestPanelData = panelData?.bookingId === panelBookingId ? panelData : null;
  // VAY-2648: a conversation opens at its latest message (once per opening, not on each refresh).
  const activeThreadId = activeDetail?.thread.id ?? null;
  const scrolledThreadId = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (scrolledThreadId.current === activeThreadId) return;
    scrolledThreadId.current = activeThreadId;
    const timeline = timelineRef.current;
    if (activeThreadId && timeline) timeline.scrollTop = timeline.scrollHeight;
  }, [activeThreadId]);
  const providerActionPending = Boolean(
    selectedThreadId && providerActionPendingThreads.has(selectedThreadId),
  );
  const eligibleStaff = useMemo(
    () =>
      staff.filter(
        (member) =>
          member.status === "active" &&
          Boolean(propertyId && member.propertyIds.includes(propertyId)),
      ),
    [propertyId, staff],
  );
  const selfMembershipId = useMemo(
    () =>
      eligibleStaff.find((member) => member.email.toLowerCase() === currentUserEmail.toLowerCase())
        ?.id ?? null,
    [currentUserEmail, eligibleStaff],
  );
  const latestInbound = useMemo(
    () =>
      [...(activeDetail?.timeline ?? [])]
        .reverse()
        .find(
          (item): item is Extract<InboxTimelineItem, { kind: "message" }> =>
            item.kind === "message" && item.message.direction === "inbound",
        )?.message ?? null,
    [activeDetail?.timeline],
  );

  const updateUrl = useCallback(
    (changes: Record<string, string | null>, push = false) => {
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      const destination = next.size ? `${pathname}?${next}` : pathname;
      if (push) router.push(destination, { scroll: false });
      else router.replace(destination, { scroll: false });
    },
    [pathname, router],
  );

  const clearPropertyData = useCallback(() => {
    listRequestSequence.current += 1;
    firstPageThreadIds.current.clear();
    hasAppendedThreadPages.current = false;
    detailRequestSequence.current += 1;
    capabilityRequestSequence.current += 1;
    directRequestSequence.current += 1;
    setThreads([]);
    setDetail(null);
    setDrafts({});
    setSummary(null);
    setTranslations({});
    setQuickReplies([]);
    setStaff([]);
    setDirectBookings([]);
    setDirectBookingId("");
    setSearch("");
    setServerSearch("");
    setCanReply(null);
    setComposerError(null);
    setUploadingName(null);
    setProviderActionPendingThreads(new Set());
    setFollowUpOpen(false);
    setPreapprovalReview(null);
    setQuickManagerOpen(false);
    setDirectOpen(false);
    setToast(null);
    setNotice(null);
    setAttentionCounts(null);
    setUnreadConversations(null);
    setCurrentUserEmail("");
    markedReadBoundary.current = null;
    updateUrl({ thread: null, booking: null });
  }, [updateUrl]);

  const loadDirectBookings = useCallback(
    async (id = propertyId) => {
      if (!id) return;
      const requestSequence = ++directRequestSequence.current;
      setDirectLoading(true);
      setDirectError(null);
      try {
        const bookings = await messagingService.listDirectBookings(id);
        if (requestSequence === directRequestSequence.current) setDirectBookings(bookings);
      } catch (error) {
        if (requestSequence !== directRequestSequence.current) return;
        const parsed = inboxError(error);
        if (isEntitlementOrResourceDenial(parsed)) {
          clearPropertyData();
          setAccessDenied(true);
        } else if (isReplyPermissionDenial(parsed)) {
          try {
            await messagingService.listThreads(id, { attentionState, limit: 1 });
            if (requestSequence !== directRequestSequence.current) return;
            setCanReply(false);
            setDirectOpen(false);
            setComposerError(t("inbox.errorReplyAccessRemovedInbox"));
          } catch {
            clearPropertyData();
            setAccessDenied(true);
          }
        } else {
          setDirectError(parsed.message);
        }
      } finally {
        if (requestSequence === directRequestSequence.current) setDirectLoading(false);
      }
    },
    [attentionState, clearPropertyData, propertyId, t],
  );

  useEffect(() => {
    let cancelled = false;
    void resolveSelectedPmsPropertyId(t("inbox.loadingContext"))
      .then((id) => {
        if (!cancelled) setPropertyId(id);
      })
      .catch((error) => {
        if (!cancelled) {
          const parsed = inboxError(error);
          setListError({ ...parsed, message: localizedErrorText(error, parsed.message, t) });
          setListLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  useEffect(() => {
    if (!propertyId) return;
    setCurrentUserEmail(
      getAuthSessionUser()?.email ?? window.localStorage.getItem("userEmail") ?? "",
    );
    // VAY-2661: without the profile keys the Inbox uses this browser's zone, as after a failed read.
    if (!canReadProfile) {
      setPropertyTimezone(browserTimeZone());
      return;
    }
    void getPmsPropertyProfile()
      .then((profile) => {
        const timeZone = profile.timezone || browserTimeZone();
        setPropertyTimezone(timeZone);
        setFollowUpAt(defaultFollowUpTime(timeZone));
      })
      .catch(() => setPropertyTimezone(browserTimeZone()));
  }, [propertyId, canReadProfile]);

  useEffect(() => {
    const timer = window.setTimeout(() => setServerSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadThreads = useCallback(
    async (cursor?: string, silent = false) => {
      if (!propertyId) return;
      const requestSequence = ++listRequestSequence.current;
      if (cursor) setListAppending(true);
      else if (!silent) setListLoading(true);
      if (!silent) setListError(null);
      try {
        const response = await messagingService.listThreads(propertyId, {
          attentionState,
          unread: unreadOnly || undefined,
          channel: channel || undefined,
          assignee: assignee || undefined,
          search: serverSearch || undefined,
          cursor,
        });
        if (requestSequence !== listRequestSequence.current) return;
        if (cursor) {
          hasAppendedThreadPages.current = true;
          setThreads((current) => uniqueThreads([...current, ...response.items]));
          setNextCursor(response.nextCursor);
        } else if (silent) {
          const previousFirstPage = firstPageThreadIds.current;
          const refreshedFirstPage = new Set(response.items.map((thread) => thread.id));
          setThreads((current) =>
            uniqueThreads([
              ...response.items,
              ...current.filter(
                (thread) => !previousFirstPage.has(thread.id) && !refreshedFirstPage.has(thread.id),
              ),
            ]),
          );
          firstPageThreadIds.current = refreshedFirstPage;
          if (!hasAppendedThreadPages.current) setNextCursor(response.nextCursor);
        } else {
          firstPageThreadIds.current = new Set(response.items.map((thread) => thread.id));
          hasAppendedThreadPages.current = false;
          setThreads(response.items);
          setNextCursor(response.nextCursor);
        }
        setAccessDenied(false);
      } catch (error) {
        if (requestSequence !== listRequestSequence.current) return;
        const parsed = inboxError(error);
        if (isReadAccessDenial(parsed)) {
          clearPropertyData();
          setAccessDenied(true);
        } else if (!silent) {
          setListError(parsed);
        }
      } finally {
        if (requestSequence === listRequestSequence.current) {
          if (!silent) setListLoading(false);
          setListAppending(false);
        }
      }
    },
    [assignee, attentionState, channel, clearPropertyData, propertyId, serverSearch, unreadOnly],
  );

  useEffect(() => {
    void loadThreads();
  }, [loadThreads, reloadList]);

  // The tab counts are read on opening and on each list reload, after Done, Snooze, Reopen or Undo,
  // and with the unread badge (the 30-second refresh and mark-read).
  useEffect(() => {
    const reload = () => setCountsReload((value) => value + 1);
    window.addEventListener("pms-inbox-unread-changed", reload);
    return () => window.removeEventListener("pms-inbox-unread-changed", reload);
  }, []);
  useEffect(() => {
    if (!propertyId || accessDenied) return;
    let cancelled = false;
    messagingService
      .unreadCount(propertyId)
      .then((count) => {
        if (cancelled) return;
        setAttentionCounts(count.attentionCounts ?? null);
        setUnreadConversations(count.threadCount);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [accessDenied, countsReload, propertyId, reloadList]);

  useEffect(() => {
    if (!propertyId) return;
    const requestSequence = ++capabilityRequestSequence.current;
    let cancelled = false;
    void Promise.allSettled([
      messagingService.getQuickReplies(propertyId),
      getPmsStaffRoster(),
    ]).then(async ([quickReplyResult, staffResult]) => {
      if (cancelled || requestSequence !== capabilityRequestSequence.current) return;
      if (quickReplyResult.status === "fulfilled") {
        setQuickReplies(quickReplyResult.value.items);
        setCanReply(true);
      } else {
        const error = inboxError(quickReplyResult.reason);
        if (isEntitlementOrResourceDenial(error)) {
          clearPropertyData();
          setAccessDenied(true);
          return;
        }
        if (isReplyPermissionDenial(error)) {
          try {
            await messagingService.listThreads(propertyId, { attentionState, limit: 1 });
          } catch {
            if (cancelled || requestSequence !== capabilityRequestSequence.current) return;
            clearPropertyData();
            setAccessDenied(true);
            return;
          }
          if (cancelled || requestSequence !== capabilityRequestSequence.current) return;
          setCanReply(false);
        } else {
          setCanReply(true);
        }
      }
      if (staffResult.status === "fulfilled") setStaff(staffResult.value);
    });
    return () => {
      cancelled = true;
    };
  }, [attentionState, clearPropertyData, propertyId, reloadCapabilities]);

  const loadDetail = useCallback(
    async (silent = false) => {
      const requestSequence = ++detailRequestSequence.current;
      const threadId = selectedThreadId;
      if (!propertyId || !threadId) {
        setDetail(null);
        setDetailLoading(false);
        return;
      }
      setDetail((current) => (current?.thread.id === threadId ? current : null));
      if (!silent) {
        setDetailLoading(true);
        setDetailError(null);
      }
      try {
        const response = await messagingService.getThread(propertyId, threadId);
        if (requestSequence !== detailRequestSequence.current) return;
        setDetail((current) =>
          current?.thread.id === response.thread.id
            ? {
                ...response,
                timeline: mergeTimeline(current.timeline, response.timeline),
                previousCursor: current.previousCursor,
              }
            : response,
        );
        if (
          !(response.providerActions ?? []).some((action) =>
            ["pending", "retrying"].includes(action.state),
          )
        ) {
          setProviderActionPendingThreads((current) => {
            if (!current.has(response.thread.id)) return current;
            const next = new Set(current);
            next.delete(response.thread.id);
            return next;
          });
        }
        setThreads((items) =>
          items.map((item) => (item.id === response.thread.id ? response.thread : item)),
        );
      } catch (error) {
        if (requestSequence !== detailRequestSequence.current) return;
        const parsed = inboxError(error);
        if (parsed.code === "thread_not_found" || isReadAccessDenial(parsed)) {
          setDetail(null);
          if (parsed.code === "thread_not_found") {
            setThreads((items) => items.filter((item) => item.id !== threadId));
            returnFocusThreadId.current = threadId;
            restoreQueueFocus.current = true;
            setReloadList((value) => value + 1);
            setNotice(t("inbox.noticeConversationUnavailable"));
          }
          updateUrl({ thread: null });
          if (isReadAccessDenial(parsed)) {
            clearPropertyData();
            setAccessDenied(true);
          }
        } else if (!silent) {
          setDetailError(parsed);
        }
      } finally {
        if (!silent && requestSequence === detailRequestSequence.current) setDetailLoading(false);
      }
    },
    [clearPropertyData, propertyId, selectedThreadId, t, updateUrl],
  );

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    const deliveryPending = activeDetail?.timeline.some(
      (item) =>
        item.kind === "message" &&
        item.message.direction === "outbound" &&
        (item.message.delivery?.state === "queued" || item.message.delivery?.state === "retrying"),
    );
    if (
      !deliveryPending &&
      !providerActionPending &&
      !(activeDetail?.providerActions ?? []).some((action) =>
        ["pending", "retrying"].includes(action.state),
      )
    )
      return;
    let cancelled = false;
    let timer = window.setTimeout(poll, 5_000);
    async function poll() {
      await loadDetail(true);
      if (!cancelled) timer = window.setTimeout(poll, 5_000);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeDetail?.timeline, activeDetail?.providerActions, loadDetail, providerActionPending]);

  useEffect(() => {
    if (!propertyId || accessDenied || listLoading || listAppending || detailLoading) return;
    let cancelled = false;
    let timer = window.setTimeout(refresh, 30_000);
    async function refresh() {
      if (document.visibilityState === "visible") {
        await Promise.allSettled([
          loadThreads(undefined, true),
          selectedThreadId ? loadDetail(true) : Promise.resolve(),
        ]);
        window.dispatchEvent(new Event("pms-inbox-unread-changed"));
      }
      if (!cancelled) timer = window.setTimeout(refresh, 30_000);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    accessDenied,
    detailLoading,
    listAppending,
    listLoading,
    loadDetail,
    loadThreads,
    propertyId,
    selectedThreadId,
  ]);

  useEffect(() => {
    if (selectedThreadId) {
      window.setTimeout(() => headingRef.current?.focus(), 0);
      return;
    }
    if (!restoreQueueFocus.current || listLoading) return;
    const focusId = returnFocusThreadId.current;
    const timer = window.setTimeout(() => {
      const exact = focusId
        ? queueRef.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(focusId)}"]`)
        : null;
      const target = exact ?? queueRef.current?.querySelector<HTMLElement>("[data-thread-id]");
      if (target) {
        target.focus();
        restoreQueueFocus.current = false;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [listLoading, selectedThreadId, threads]);

  useEffect(() => {
    setSummary(null);
    setTranslations({});
    setComposerError(null);
  }, [selectedThreadId]);

  useEffect(() => {
    if (!propertyId || !activeDetail || !latestInbound || activeDetail.thread.unreadCount === 0)
      return;
    const boundary = `${propertyId}:${activeDetail.thread.id}:${latestInbound.id}`;
    if (markedReadBoundary.current === boundary) return;
    markedReadBoundary.current = boundary;
    void messagingService
      .markRead(propertyId, activeDetail.thread.id, latestInbound.id)
      .then((response) => {
        const markedAt = new Date().toISOString();
        setThreads((items) =>
          response.unreadCount === 0 && unreadOnly
            ? items.filter((item) => item.id !== activeDetail.thread.id)
            : items.map((item) =>
                item.id === activeDetail.thread.id
                  ? { ...item, unreadCount: response.unreadCount }
                  : item,
              ),
        );
        setDetail((current) => {
          if (current?.thread.id !== activeDetail.thread.id) return current;
          let reachedBoundary = false;
          return {
            ...current,
            thread: { ...current.thread, unreadCount: response.unreadCount },
            timeline: current.timeline.map((item) => {
              if (reachedBoundary || item.kind !== "message") return item;
              if (item.message.direction !== "inbound") return item;
              const marked = {
                ...item,
                message: { ...item.message, readAt: item.message.readAt ?? markedAt },
              };
              if (item.message.id === latestInbound.id) reachedBoundary = true;
              return marked;
            }),
          };
        });
        window.dispatchEvent(new Event("pms-inbox-unread-changed"));
      })
      .catch((error) => {
        markedReadBoundary.current = null;
        if (isReadAccessDenial(inboxError(error))) {
          clearPropertyData();
          setAccessDenied(true);
        }
      });
  }, [activeDetail, clearPropertyData, latestInbound, propertyId, unreadOnly]);

  // VAY-2527: a draft an AI app saved goes into an empty reply box, marked; vayada never writes
  // over text in the box. One sent, discarded or undone elsewhere leaves the box when its text is
  // still the AI's.
  const waitingAiDraft = activeDetail?.replyDraft ?? null;
  useEffect(() => {
    if (!selectedThreadId || !activeDetail) return;
    setDrafts((current) => {
      const local = current[selectedThreadId] ?? EMPTY_DRAFT;
      if (waitingAiDraft) {
        if (
          local.aiDraft?.id === waitingAiDraft.id ||
          local.dismissedAiDraftId === waitingAiDraft.id ||
          local.reply.trim()
        )
          return current;
        return {
          ...current,
          [selectedThreadId]: {
            ...local,
            reply: waitingAiDraft.text,
            aiDraft: waitingAiDraft,
            assisted: null,
          },
        };
      }
      if (!local.aiDraft) return current;
      return {
        ...current,
        [selectedThreadId]: {
          ...local,
          reply: local.reply === local.aiDraft.text ? "" : local.reply,
          aiDraft: null,
        },
      };
    });
  }, [activeDetail, selectedThreadId, waitingAiDraft]);

  useEffect(() => {
    if (!bookingFromUrl || !propertyId || canReply !== true) return;
    setDirectBookingId(bookingFromUrl);
    setDirectOpen(true);
    void loadDirectBookings(propertyId);
  }, [bookingFromUrl, canReply, loadDirectBookings, propertyId]);

  function updateDraft(patch: Partial<Draft>) {
    if (!selectedThreadId) return;
    setDrafts((current) => ({
      ...current,
      [selectedThreadId]: { ...(current[selectedThreadId] ?? EMPTY_DRAFT), ...patch },
    }));
  }

  function openThread(threadId: string) {
    setNotice(null);
    returnFocusThreadId.current = threadId;
    updateUrl({ thread: threadId }, true);
  }

  function closeThread() {
    returnFocusThreadId.current = returnFocusThreadId.current ?? selectedThreadId;
    restoreQueueFocus.current = true;
    updateUrl({ thread: null }, true);
  }

  async function loadEarlier() {
    if (!propertyId || !detail?.previousCursor || earlierLoading) return;
    const threadId = detail.thread.id;
    const previousHeight = timelineRef.current?.scrollHeight ?? 0;
    const previousTop = timelineRef.current?.scrollTop ?? 0;
    setEarlierLoading(true);
    try {
      const response = await messagingService.getThread(
        propertyId,
        threadId,
        detail.previousCursor,
      );
      setDetail((current) =>
        current?.thread.id === threadId
          ? {
              ...current,
              thread: response.thread,
              timeline: [...response.timeline, ...current.timeline],
              previousCursor: response.previousCursor,
            }
          : current,
      );
      if (selectedThreadIdRef.current !== threadId) return;
      window.requestAnimationFrame(() => {
        if (timelineRef.current) {
          timelineRef.current.scrollTop =
            previousTop + timelineRef.current.scrollHeight - previousHeight;
        }
      });
    } catch (error) {
      const parsed = inboxError(error);
      if (isReadAccessDenial(parsed)) {
        clearPropertyData();
        setAccessDenied(true);
      } else if (selectedThreadIdRef.current === threadId) {
        setDetailError(parsed);
      }
    } finally {
      setEarlierLoading(false);
    }
  }

  async function handleMutation(
    name: string,
    mutation: () => Promise<void>,
    fallback: string,
    targetThreadId = selectedThreadId,
  ) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setMutationBusy(name);
    setComposerError(null);
    try {
      await mutation();
      if (["done", "follow-up", "reopen", "undo"].includes(name))
        setCountsReload((value) => value + 1);
    } catch (error) {
      const parsed = inboxError(error);
      if (await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedReadOnly"))) {
        return;
      }
      if (targetThreadId && selectedThreadIdRef.current !== targetThreadId) {
        setReloadList((value) => value + 1);
      } else if (parsed.code === "thread_version_conflict") {
        await loadDetail();
        setComposerError(t("inbox.errorConversationChanged"));
      } else {
        setComposerError(parsed.message || fallback);
      }
    } finally {
      mutationInFlight.current = false;
      setMutationBusy(null);
    }
  }

  async function handleCommandAccessDenial(
    error: ReturnType<typeof inboxError>,
    replyMessage: string,
  ): Promise<boolean> {
    if (isReplyPermissionDenial(error)) {
      await handleReplyPermissionDenied(replyMessage);
      return true;
    }
    if (isReadAccessDenial(error)) {
      clearPropertyData();
      setAccessDenied(true);
      return true;
    }
    return false;
  }

  async function handleReplyPermissionDenied(message: string) {
    setFollowUpOpen(false);
    setPreapprovalReview(null);
    setQuickManagerOpen(false);
    setDirectOpen(false);
    if (!propertyId) {
      clearPropertyData();
      setAccessDenied(true);
      return;
    }
    try {
      const currentThreadId = selectedThreadIdRef.current;
      if (currentThreadId) {
        const response = await messagingService.getThread(propertyId, currentThreadId);
        if (selectedThreadIdRef.current !== currentThreadId) return;
        setDetail(response);
        setThreads((items) =>
          items.map((item) => (item.id === response.thread.id ? response.thread : item)),
        );
      } else {
        const response = await messagingService.listThreads(propertyId, {
          attentionState,
          unread: unreadOnly || undefined,
          channel: channel || undefined,
          assignee: assignee || undefined,
          search: serverSearch || undefined,
        });
        if (selectedThreadIdRef.current) return;
        setThreads(response.items);
        setNextCursor(response.nextCursor);
      }
      setCanReply(false);
      setComposerError(message);
    } catch {
      clearPropertyData();
      setAccessDenied(true);
    }
  }

  async function markDone() {
    if (!propertyId || !detail) return;
    const thread = detail.thread;
    await handleMutation(
      "done",
      async () => {
        const result = await messagingService.triage(propertyId, thread.id, "done", thread.version);
        if (selectedThreadIdRef.current !== thread.id) {
          setReloadList((value) => value + 1);
          return;
        }
        setToast({
          threadId: thread.id,
          version: result.threadVersion,
          guestName: inboxGuestName(thread),
        });
        if (attentionState !== "done") {
          setThreads((items) => items.filter((item) => item.id !== thread.id));
          closeThread();
        } else {
          applyThreadUpdate({
            attentionState: "done",
            followUpAt: null,
            version: result.threadVersion,
          });
        }
      },
      t("inbox.errorMarkDone"),
      thread.id,
    );
  }

  async function takeOver() {
    if (!propertyId || !detail?.thread.concierge) return;
    const thread = detail.thread;
    const concierge = detail.thread.concierge;
    await handleMutation(
      "take-over",
      async () => {
        const result = await messagingService.takeOver(propertyId, thread.id);
        if (selectedThreadIdRef.current !== thread.id) return;
        applyThreadUpdate({
          concierge: { ...concierge, answering: "team", teamActiveUntil: result.teamActiveUntil },
        });
      },
      t("inbox.errorTakeOver"),
      thread.id,
    );
  }

  async function undoDone() {
    if (!propertyId || !toast) return;
    const current = toast;
    await handleMutation(
      "undo",
      async () => {
        await messagingService.triage(propertyId, current.threadId, "reopen", current.version);
        setToast(null);
        updateUrl({ attentionState: "needs_attention", thread: current.threadId }, true);
        setReloadList((value) => value + 1);
      },
      t("inbox.errorReopen"),
    );
  }

  /** Snooze until `value`, a property-local "YYYY-MM-DDTHH:mm": a Snooze menu choice or the dialog's. */
  async function submitFollowUp(value = followUpAt) {
    if (!propertyId || !detail) return;
    const thread = detail.thread;
    const followUpInstant = propertyLocalDateTimeToIso(value, propertyTimezone);
    if (!followUpInstant || new Date(followUpInstant).getTime() <= Date.now()) {
      setComposerError(
        t("inbox.errorFutureTime", { timezone: formatTimezoneLabel(propertyTimezone) }),
      );
      return;
    }
    await handleMutation(
      "follow-up",
      async () => {
        const result = await messagingService.triage(
          propertyId,
          thread.id,
          "follow-up",
          thread.version,
          followUpInstant,
        );
        if (selectedThreadIdRef.current !== thread.id) {
          setReloadList((value) => value + 1);
          return;
        }
        setFollowUpOpen(false);
        setPreapprovalReview(null);
        if (attentionState !== "follow_up") {
          setThreads((items) => items.filter((item) => item.id !== thread.id));
          closeThread();
        } else {
          applyThreadUpdate({
            attentionState: "follow_up",
            followUpAt: result.followUpAt,
            version: result.threadVersion,
          });
        }
      },
      t("inbox.errorScheduleFollowUp"),
      thread.id,
    );
  }

  async function reopenThread() {
    if (!propertyId || !detail) return;
    const thread = detail.thread;
    await handleMutation(
      "reopen",
      async () => {
        await messagingService.triage(propertyId, thread.id, "reopen", thread.version);
        if (selectedThreadIdRef.current !== thread.id) {
          setReloadList((value) => value + 1);
          return;
        }
        setThreads((items) => items.filter((item) => item.id !== thread.id));
        closeThread();
      },
      t("inbox.errorReopen"),
      thread.id,
    );
  }

  async function assignThread(membershipId: string) {
    if (!propertyId || !detail) return;
    const thread = detail.thread;
    await handleMutation(
      "assign",
      async () => {
        const result = await messagingService.assign(
          propertyId,
          thread.id,
          thread.version,
          membershipId || null,
        );
        applyThreadUpdate({ assignedTo: result.assignedTo, version: result.threadVersion });
      },
      t("inbox.errorUpdateAssignee"),
      thread.id,
    );
  }

  // VAY-2650: E marks the open conversation done, as the button says, unless the person is typing
  // or a dialog is open.
  const markDoneRef = useRef(markDone);
  markDoneRef.current = markDone;
  const shortcutReady =
    canReply === true &&
    !!activeDetail &&
    activeDetail.thread.attentionState !== "done" &&
    !followUpOpen &&
    !quickManagerOpen &&
    !directOpen &&
    !contextOpen &&
    !preapprovalReview &&
    !mutationBusy;
  useEffect(() => {
    if (!shortcutReady) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key.toLowerCase() !== "e" || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (
        isTypingTarget(event.target) ||
        document.querySelector('[role="dialog"], [data-inbox-menu]')
      )
        return;
      event.preventDefault();
      void markDoneRef.current();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutReady]);

  async function copyConversationLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setNotice(t("inbox.linkCopied"));
      window.setTimeout(
        () => setNotice((current) => (current === t("inbox.linkCopied") ? null : current)),
        2_500,
      );
    } catch {
      setNotice(t("inbox.linkNotCopied"));
    }
  }

  function applyThreadUpdate(patch: Partial<InboxThread>) {
    if (!detail) return;
    const threadId = detail.thread.id;
    setDetail((current) =>
      current?.thread.id === threadId
        ? { ...current, thread: { ...current.thread, ...patch } }
        : current,
    );
    setThreads((items) =>
      items.map((thread) => (thread.id === threadId ? { ...thread, ...patch } : thread)),
    );
  }

  async function submitComposer() {
    if (!propertyId || !detail || composerBusy) return;
    const threadId = detail.thread.id;
    const text = composerMode === "reply" ? draft.reply.trim() : draft.note.trim();
    if (!text && (composerMode === "note" || draft.attachments.length === 0)) return;
    setComposerBusy(true);
    setComposerError(null);
    try {
      if (composerMode === "note") {
        const response = await messagingService.addNote(
          propertyId,
          threadId,
          detail.thread.version,
          text,
        );
        setDetail((current) =>
          current?.thread.id === threadId
            ? {
                ...current,
                thread: { ...current.thread, version: response.threadVersion },
                timeline: [...current.timeline, { kind: "internal_note", note: response.note }],
              }
            : current,
        );
        setDrafts((current) => {
          const currentDraft = current[threadId] ?? EMPTY_DRAFT;
          return {
            ...current,
            [threadId]: {
              ...currentDraft,
              note: currentDraft.note === draft.note ? "" : currentDraft.note,
            },
          };
        });
      } else {
        const response = await messagingService.reply(propertyId, threadId, {
          expectedThreadVersion: detail.thread.version,
          text: text || null,
          attachmentMediaIds: draft.attachments.map((attachment) => attachment.mediaId),
        });
        const optimisticMessage: InboxMessage = {
          id: response.messageId,
          direction: "outbound",
          sender: { type: "property_user", name: "You" },
          text: text || null,
          occurredAt: response.acceptedAt,
          readAt: null,
          attachments: draft.attachments.map((attachment) => ({
            id: `prepared-${attachment.mediaId}`,
            availability: "available",
            ...attachment,
            accessPath: "",
          })),
          delivery: response.delivery,
        };
        setDetail((current) =>
          current?.thread.id === threadId
            ? {
                ...current,
                thread: {
                  ...current.thread,
                  version: response.threadVersion,
                  attentionState: "needs_attention",
                  followUpAt: null,
                },
                timeline: [...current.timeline, { kind: "message", message: optimisticMessage }],
              }
            : current,
        );
        if (response.delivery.state === "held") {
          if (selectedThreadIdRef.current === threadId) {
            setComposerError(t("inbox.errorAcceptedNotDelivered"));
          }
        } else {
          const acceptedMediaIds = new Set(
            draft.attachments.map((attachment) => attachment.mediaId),
          );
          setDrafts((current) => {
            const currentDraft = current[threadId] ?? EMPTY_DRAFT;
            const replyUnchanged = currentDraft.reply === draft.reply;
            return {
              ...current,
              [threadId]: {
                ...currentDraft,
                reply: replyUnchanged ? "" : currentDraft.reply,
                attachments: currentDraft.attachments.filter(
                  (attachment) => !acceptedMediaIds.has(attachment.mediaId),
                ),
                assisted: replyUnchanged ? null : currentDraft.assisted,
                // VAY-2527: the sent reply removed the AI draft that waited.
                aiDraft: null,
              },
            };
          });
        }
        if (selectedThreadIdRef.current === threadId) await loadDetail(true);
      }
      setReloadList((value) => value + 1);
    } catch (error) {
      const parsed = inboxError(error);
      if (await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedDraftPreserved")))
        return;
      if (selectedThreadIdRef.current !== threadId) return;
      if (parsed.code === "thread_version_conflict") {
        await loadDetail();
        setComposerError(t("inbox.errorConversationChangedDraftPreserved"));
      } else if (parsed.code === "other_booking_details") {
        setComposerError(t("inbox.errorOtherBookingDetails"));
      } else {
        setComposerError(parsed.message || t("inbox.errorMessageNotAccepted"));
      }
    } finally {
      setComposerBusy(false);
    }
  }

  /** VAY-2527: Discard on the AI draft's line. The box empties when it holds the AI's draft. */
  async function discardAiDraft() {
    const threadId = selectedThreadId;
    const waiting = activeDetail?.replyDraft;
    if (!propertyId || !threadId || !waiting || composerBusy) return;
    setComposerError(null);
    setComposerBusy(true);
    try {
      await messagingService.discardReplyDraft(propertyId, threadId, waiting.id);
    } catch (error) {
      const parsed = inboxError(error);
      if (await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedDraftPreserved")))
        return;
      // Sent or discarded already: it is gone either way.
      if (parsed.code !== "reply_draft_not_found") {
        if (selectedThreadIdRef.current === threadId)
          setComposerError(t("inbox.errorAiDraftDiscard"));
        return;
      }
    } finally {
      setComposerBusy(false);
    }
    setDrafts((current) => {
      const local = current[threadId] ?? EMPTY_DRAFT;
      return {
        ...current,
        [threadId]: { ...local, reply: local.aiDraft ? "" : local.reply, aiDraft: null },
      };
    });
    setDetail((current) =>
      current?.thread.id === threadId ? { ...current, replyDraft: null } : current,
    );
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      composerMode === "reply" &&
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      detail?.thread.replyRoute.state === "ready"
    ) {
      event.preventDefault();
      void submitComposer();
    }
  }

  async function prepareAttachment(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !propertyId || !detail || attachmentUploadInFlight.current) return;
    const threadId = detail.thread.id;
    attachmentUploadInFlight.current = true;
    setUploadingName(file.name);
    setComposerError(null);
    try {
      const prepared = await uploadPmsInboxAttachment({
        propertyId,
        threadId,
        file,
      });
      setDrafts((current) => {
        const currentDraft = current[threadId] ?? EMPTY_DRAFT;
        return {
          ...current,
          [threadId]: {
            ...currentDraft,
            attachments: [...currentDraft.attachments, prepared],
          },
        };
      });
    } catch (error) {
      const parsed = inboxError(error);
      if (
        !(await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedDraftPreserved")))
      ) {
        if (selectedThreadIdRef.current !== threadId) return;
        setComposerError(parsed.message || t("inbox.errorAttachmentPrepare"));
      }
    } finally {
      attachmentUploadInFlight.current = false;
      setUploadingName(null);
    }
  }

  async function insertQuickReply(quickReplyId: string) {
    if (!propertyId || !detail) return;
    const threadId = detail.thread.id;
    setAssistBusy(`quick-${quickReplyId}`);
    setComposerError(null);
    try {
      const preview = await messagingService.previewQuickReply(propertyId, threadId, quickReplyId);
      if (selectedThreadIdRef.current !== threadId) return;
      if (!preview.composerUseAllowed || preview.unresolvedVariables.length) {
        setComposerError(
          t("inbox.errorQuickReplyVariables", {
            variables: preview.unresolvedVariables.join(", "),
          }),
        );
        return;
      }
      updateDraft({ reply: preview.renderedText, assisted: null });
    } catch (error) {
      const parsed = inboxError(error);
      if (
        !(await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedDraftPreserved")))
      ) {
        if (selectedThreadIdRef.current !== threadId) return;
        setComposerError(parsed.message);
      }
    } finally {
      setAssistBusy(null);
    }
  }

  async function assist(
    kind: "draft_reply" | "summarize" | "translate_draft" | "translate_message",
    message?: InboxMessage,
  ) {
    if (!propertyId || !detail) return;
    const threadId = detail.thread.id;
    const throughMessageId = latestInbound?.id;
    if ((kind === "draft_reply" || kind === "summarize") && !throughMessageId) return;
    const sourceText = kind === "translate_message" ? message?.text : draft.reply;
    if ((kind === "translate_message" || kind === "translate_draft") && !sourceText?.trim()) return;
    setAssistBusy(message ? `${kind}-${message.id}` : kind);
    setComposerError(null);
    try {
      const response = await messagingService.assist(
        propertyId,
        threadId,
        kind === "draft_reply" || kind === "summarize"
          ? { kind, throughMessageId: throughMessageId! }
          : { kind, sourceText: sourceText!, targetLanguage: assistLanguage },
      );
      if (selectedThreadIdRef.current !== threadId) return;
      if (kind === "summarize") setSummary(response);
      else if (kind === "translate_message" && message) {
        setTranslations((current) => ({ ...current, [message.id]: response }));
      } else {
        updateDraft({ reply: response.assistedText, assisted: response });
      }
    } catch (error) {
      const parsed = inboxError(error);
      if (
        !(await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedDraftPreserved")))
      ) {
        if (selectedThreadIdRef.current !== threadId) return;
        setComposerError(t("inbox.errorAssistManualFallback", { error: parsed.message }));
      }
    } finally {
      setAssistBusy(null);
    }
  }

  async function noReplyNeeded(
    action: "no-reply-needed" | "close" | "preapprove" = "no-reply-needed",
  ) {
    if (!propertyId || !detail || providerActionPending || mutationInFlight.current) return;
    if (
      action === "preapprove" &&
      (!preapprovalReview ||
        preapprovalReview.thread.id !== detail.thread.id ||
        preapprovalReview.thread.version !== detail.thread.version ||
        !detail.availableProviderActions.includes("airbnb_preapprove"))
    )
      return;
    setPreapprovalReview(null);
    const threadId = detail.thread.id;
    setProviderActionPendingThreads((current) => new Set(current).add(threadId));
    await handleMutation(
      "provider-action",
      async () => {
        try {
          await messagingService.providerNoReplyNeeded(
            propertyId,
            threadId,
            detail.thread.version,
            action,
          );
        } catch (error) {
          if (inboxError(error).status !== null) {
            setProviderActionPendingThreads((current) => {
              const next = new Set(current);
              next.delete(threadId);
              return next;
            });
          }
          throw error;
        }
        if (selectedThreadIdRef.current === threadId) await loadDetail(true);
        else setReloadList((value) => value + 1);
      },
      t(
        action === "preapprove"
          ? "inbox.errorPreapproval"
          : action === "close"
            ? "inbox.errorChannexUpdate"
            : "inbox.errorBookingComUpdate",
      ),
      threadId,
    );
  }

  async function startDirectThread() {
    if (!propertyId || !directBookingId) return;
    setDirectLoading(true);
    setDirectError(null);
    try {
      const response = await messagingService.startDirectEmail(propertyId, directBookingId);
      setDirectOpen(false);
      updateUrl(
        { booking: null, thread: response.thread.id, attentionState: "needs_attention" },
        true,
      );
      setReloadList((value) => value + 1);
    } catch (error) {
      const parsed = inboxError(error);
      if (!(await handleCommandAccessDenial(parsed, t("inbox.errorReplyAccessRemovedReadOnly")))) {
        setDirectError(parsed.message);
      }
    } finally {
      setDirectLoading(false);
    }
  }

  if (accessDenied) {
    return (
      <InboxDenied
        onRetry={() => {
          setAccessDenied(false);
          setReloadList((value) => value + 1);
          setReloadCapabilities((value) => value + 1);
        }}
      />
    );
  }

  // VAY-2745: the guest panel's column shows only with a conversation picked, so it doesn't jump
  // while the next conversation loads.
  const showGuestPanel = Boolean(selectedThreadId);
  return (
    <section
      className="relative flex h-[calc(100dvh-3rem)] min-h-0 flex-col overflow-hidden bg-white md:min-h-[480px] md:bg-transparent md:p-6"
      aria-label={t("inbox.guestInbox")}
    >
      {/* VAY-2745: the page header of the PMS's other pages: the title in the same place, the
          counts under it and New message top right. On a phone an open conversation takes the
          whole screen, as before. */}
      <PageHeader
        title={t("inbox.title")}
        subtitle={<InboxSubtitle counts={attentionCounts} unread={unreadConversations} />}
        actions={
          canReply === true ? (
            <button
              type="button"
              onClick={() => {
                setDirectError(null);
                setDirectOpen(true);
                void loadDirectBookings();
              }}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary-600 px-3 text-sm font-semibold text-white transition-colors hover:bg-primary-700 md:px-4"
            >
              <PlusIcon className="h-4 w-4" aria-hidden="true" />
              {t("inbox.newMessage")}
            </button>
          ) : undefined
        }
        className={cn(
          "shrink-0 px-4 pb-3 pt-4 md:mb-5 md:p-0",
          selectedThreadId && "hidden md:grid",
        )}
      />
      {/* One white card, as high as what's left of the screen (VAY-2648): the list, the
          conversation and the guest panel each scroll on their own inside it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white md:rounded-xl md:border md:border-gray-200">
        <InboxToolbar
          className={cn(selectedThreadId && "hidden md:block")}
          search={search}
          onSearch={setSearch}
          unreadOnly={unreadOnly}
          channel={channel}
          assignee={assignee}
          staff={eligibleStaff}
          onFilter={(key, value) => updateUrl({ [key]: value || null, thread: null })}
          attentionState={attentionState}
          counts={attentionCounts}
          onAttention={(value) => updateUrl({ attentionState: value, thread: null }, true)}
        />
        {/* VAY-2650: at 1280px the three columns (976px at least) fit beside the PMS menu (240px,
            VAY-2649). VAY-2745: with no conversation open, the empty guest panel is left out. */}
        <div
          className={cn(
            "grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[280px_minmax(0,1fr)]",
            showGuestPanel
              ? "min-[1280px]:grid-cols-[320px_minmax(384px,1fr)_272px]"
              : "min-[1280px]:grid-cols-[320px_minmax(384px,1fr)]",
          )}
        >
          <div
            className={cn(
              "flex h-full min-w-0 flex-col border-r border-gray-200 bg-white",
              selectedThreadId && "hidden md:flex",
            )}
          >
            <ForwardedThreadQueue
              ref={queueRef}
              threads={threads}
              selectedThreadId={selectedThreadId}
              loading={listLoading}
              appending={listAppending}
              error={listError}
              nextCursor={nextCursor}
              attentionState={attentionState}
              today={propertyToday(propertyTimezone)}
              timezone={propertyTimezone}
              onOpen={openThread}
              onRetry={() => void loadThreads()}
              onLoadMore={() => nextCursor && void loadThreads(nextCursor)}
            />
          </div>

          <div className={cn("min-w-0 bg-white", !selectedThreadId && "hidden md:block")}>
            {!selectedThreadId ? (
              <NoSelection />
            ) : detailLoading && !activeDetail ? (
              <ConversationSkeleton />
            ) : detailError && !activeDetail ? (
              <PaneError error={detailError} onRetry={() => void loadDetail()} />
            ) : activeDetail ? (
              <div className="flex h-full min-w-0 flex-col">
                <ForwardedConversationHeader
                  ref={headingRef}
                  thread={activeDetail.thread}
                  canReply={canReply === true}
                  staff={eligibleStaff}
                  selfMembershipId={selfMembershipId}
                  mutationBusy={mutationBusy}
                  providerActionAvailable={activeDetail.availableProviderActions.includes(
                    "booking_com_no_reply_needed",
                  )}
                  providerActionPending={
                    providerActionPending ||
                    (activeDetail.providerActions ?? []).some((action) =>
                      ["pending", "retrying"].includes(action.state),
                    )
                  }
                  providerCloseAvailable={activeDetail.availableProviderActions.includes(
                    "channex_close",
                  )}
                  onProviderClose={() => void noReplyNeeded("close")}
                  onBack={closeThread}
                  onContext={() => setContextOpen(true)}
                  onDone={() => void markDone()}
                  timezone={propertyTimezone}
                  today={propertyToday(propertyTimezone)}
                  onSnooze={(value) => {
                    setComposerError(null);
                    void submitFollowUp(value);
                  }}
                  onSnoozePick={() => {
                    setComposerError(null);
                    setFollowUpOpen(true);
                  }}
                  onReopen={() => void reopenThread()}
                  onAssign={(id) => void assignThread(id)}
                  onNoReplyNeeded={() => void noReplyNeeded()}
                  onCopyLink={() => void copyConversationLink()}
                />
                {canReply === true &&
                  activeDetail.inquiryPreapproval &&
                  activeDetail.availableProviderActions.includes("airbnb_preapprove") && (
                    <div className="border-b border-gray-100 px-4 py-3">
                      <button
                        type="button"
                        disabled={providerActionPending || !!mutationBusy}
                        onClick={() => setPreapprovalReview(activeDetail)}
                        className="rounded-md bg-gray-950 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
                      >
                        {t("inbox.preapproveInquiry")}
                      </button>
                    </div>
                  )}
                {(activeDetail.providerActions ?? []).map((outcome) => (
                  <p
                    key={outcome.action}
                    role="status"
                    className="border-b border-gray-100 bg-gray-50 px-4 py-2 text-xs text-gray-700"
                  >
                    {outcome.action === "airbnb_preapprove"
                      ? t("inbox.preapproval")
                      : outcome.action === "channex_close"
                        ? t("inbox.providerClosure")
                        : t("inbox.providerNoReply")}
                    :{" "}
                    {outcome.state === "confirmed"
                      ? t("inbox.providerConfirmed")
                      : outcome.state === "pending"
                        ? t("inbox.providerPending")
                        : outcome.state === "retrying"
                          ? t("inbox.providerRetrying")
                          : outcome.reason === "ambiguous_provider_outcome"
                            ? t("inbox.providerUncertain")
                            : t("inbox.providerFailed")}
                    {outcome.threadVersion !== activeDetail.thread.version &&
                      t("inbox.providerChanged")}{" "}
                    {t(
                      outcome.action === "airbnb_preapprove"
                        ? "inbox.preapprovalNotBooked"
                        : "inbox.providerLocalOnly",
                    )}
                  </p>
                ))}
                <ForwardedConversationTimeline
                  ref={timelineRef}
                  timeline={activeDetail.timeline}
                  previousCursor={activeDetail.previousCursor}
                  earlierLoading={earlierLoading}
                  summary={summary}
                  latestInboundId={latestInbound?.id ?? null}
                  translations={translations}
                  assistBusy={assistBusy}
                  canAssist={INBOX_AI_ASSISTANCE && canReply === true}
                  sourceThread={activeDetail.thread}
                  onLoadEarlier={() => void loadEarlier()}
                  onDismissSummary={() => setSummary(null)}
                  onDismissTranslation={(id) =>
                    setTranslations((current) => {
                      const next = { ...current };
                      delete next[id];
                      return next;
                    })
                  }
                  onTranslate={(message) => void assist("translate_message", message)}
                  onCopyToDraft={(text) => updateDraft({ reply: text })}
                  guestName={
                    activeDetail.thread.concierge ? inboxGuestName(activeDetail.thread) : undefined
                  }
                />
                {activeDetail.thread.concierge ? (
                  // Instagram (decision 257): no reply box; the team answers in the Instagram app.
                  <ConciergeBar
                    concierge={activeDetail.thread.concierge}
                    done={activeDetail.thread.attentionState === "done"}
                    canTakeOver={canReply === true}
                    busy={mutationBusy === "take-over"}
                    error={composerError}
                    onTakeOver={() => void takeOver()}
                  />
                ) : canReply === false ? (
                  <div className="shrink-0 border-t border-gray-200 bg-white px-4 py-3 text-sm text-gray-600">
                    <LockClosedIcon className="mr-2 inline h-4 w-4" />
                    {t("inbox.replyAccessRequired")}
                  </div>
                ) : canReply === null ? (
                  <div className="shrink-0 border-t border-gray-200 bg-white px-4 py-4 text-sm text-gray-500">
                    {t("inbox.checkingReplyAccess")}
                  </div>
                ) : (
                  <>
                    <ConversationHint
                      mode={composerMode}
                      draft={draft}
                      waitingAiDraft={waitingAiDraft}
                      latestInboundId={latestInbound?.id ?? null}
                      busy={composerBusy}
                      noReplyNeededSince={
                        activeDetail.thread.conversationContext.state === "linked" &&
                        inboxRowStatus(activeDetail.thread, propertyToday(propertyTimezone))
                          ?.kind === "no_reply_needed"
                          ? activeDetail.thread.conversationContext.stay.checkOut
                          : null
                      }
                      doneBusy={mutationBusy !== null}
                      onUseAiDraft={() =>
                        waitingAiDraft &&
                        updateDraft({
                          reply: waitingAiDraft.text,
                          aiDraft: waitingAiDraft,
                          assisted: null,
                        })
                      }
                      onDiscardAiDraft={() => void discardAiDraft()}
                      onMarkDone={() => void markDone()}
                    />
                    <Composer
                      mode={composerMode}
                      draft={draft}
                      thread={activeDetail.thread}
                      route={activeDetail.thread.replyRoute}
                      quickReplies={quickReplies}
                      busy={composerBusy}
                      uploadName={uploadingName}
                      assistBusy={assistBusy}
                      assistLanguage={assistLanguage}
                      error={composerError}
                      latestInboundId={latestInbound?.id ?? null}
                      onMode={setComposerMode}
                      onReply={(reply) =>
                        // VAY-2527: emptying the box of the AI's draft ends its mark; what the
                        // person types next is theirs.
                        updateDraft(
                          !reply.trim() && draft.aiDraft
                            ? { reply, aiDraft: null, dismissedAiDraftId: draft.aiDraft.id }
                            : { reply },
                        )
                      }
                      onNote={(note) => updateDraft({ note })}
                      onRemoveAttachment={(mediaId) =>
                        updateDraft({
                          attachments: draft.attachments.filter((item) => item.mediaId !== mediaId),
                        })
                      }
                      onAttachment={prepareAttachment}
                      onQuickReply={(id) => void insertQuickReply(id)}
                      onManageQuickReplies={() => setQuickManagerOpen(true)}
                      onAssist={(kind) => void assist(kind)}
                      onAssistLanguage={setAssistLanguage}
                      onSubmit={() => void submitComposer()}
                      onKeyDown={handleComposerKeyDown}
                    />
                  </>
                )}
              </div>
            ) : null}
          </div>

          {showGuestPanel && (
            <aside className="hidden min-w-0 border-l border-gray-200 bg-white min-[1280px]:block">
              {activeDetail ? (
                <ConversationContext
                  key={activeDetail.thread.id}
                  thread={activeDetail.thread}
                  today={propertyToday(propertyTimezone)}
                  data={guestPanelData}
                />
              ) : null}
            </aside>
          )}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="absolute left-1/2 top-3 z-40 -translate-x-1/2 rounded-md bg-gray-950 px-3 py-2 text-xs font-semibold text-white shadow-lg"
        >
          {notice}
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="absolute bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-gray-950 px-4 py-3 text-sm text-white shadow-xl"
        >
          <span>{t("inbox.markedDone", { guestName: toast.guestName })}</span>
          <button
            type="button"
            className="font-semibold text-white underline underline-offset-2"
            onClick={() => void undoDone()}
            disabled={mutationBusy === "undo"}
          >
            {t("inbox.undo")}
          </button>
        </div>
      )}

      {contextOpen && activeDetail && (
        <ContextDrawer
          thread={activeDetail.thread}
          today={propertyToday(propertyTimezone)}
          data={guestPanelData}
          onClose={() => setContextOpen(false)}
        />
      )}

      {preapprovalReview?.inquiryPreapproval &&
        activeDetail?.thread.id === preapprovalReview.thread.id && (
          <Modal
            onClose={() => setPreapprovalReview(null)}
            ariaLabel={t("inbox.preapproveInquiry")}
            footer={
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPreapprovalReview(null)}
                  className="rounded-md border border-gray-200 px-4 py-2 text-sm"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  disabled={
                    canReply !== true ||
                    providerActionPending ||
                    !!mutationBusy ||
                    activeDetail.thread.version !== preapprovalReview.thread.version ||
                    !activeDetail.availableProviderActions.includes("airbnb_preapprove")
                  }
                  onClick={() => void noReplyNeeded("preapprove")}
                  className="rounded-md bg-gray-950 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
                >
                  {t("inbox.confirmPreapproval")}
                </button>
              </div>
            }
          >
            <div className="space-y-4 text-sm text-gray-700">
              <h2 className="text-lg font-semibold text-gray-950">
                {t("inbox.preapproveInquiry")}
              </h2>
              <p>
                {t("inbox.preapprovalStay", {
                  arrival: preapprovalReview.inquiryPreapproval.arrivalDate,
                  departure: preapprovalReview.inquiryPreapproval.departureDate,
                  adults: preapprovalReview.inquiryPreapproval.adults,
                  children: preapprovalReview.inquiryPreapproval.children,
                })}
              </p>
              <p>
                {t("inbox.preapprovalListing", {
                  listing: preapprovalReview.inquiryPreapproval.listingId,
                })}
              </p>
              <p>{t("inbox.preapprovalTerms")}</p>
              {activeDetail.thread.version !== preapprovalReview.thread.version && (
                <p role="alert">{t("inbox.preapprovalChanged")}</p>
              )}
            </div>
          </Modal>
        )}
      {followUpOpen && activeDetail && (
        <FollowUpDialog
          value={followUpAt}
          timezone={propertyTimezone}
          busy={mutationBusy === "follow-up"}
          error={composerError}
          onChange={setFollowUpAt}
          onClose={() => setFollowUpOpen(false)}
          onSubmit={() => void submitFollowUp()}
        />
      )}

      {quickManagerOpen && propertyId && (
        <QuickReplyManager
          propertyId={propertyId}
          items={quickReplies}
          onItems={setQuickReplies}
          onAccessDenied={(error) =>
            handleCommandAccessDenial(error, t("inbox.errorReplyAccessRemovedReadOnly"))
          }
          onClose={() => setQuickManagerOpen(false)}
        />
      )}

      {directOpen && (
        <DirectThreadDialog
          bookings={directBookings}
          value={directBookingId}
          loading={directLoading}
          error={directError}
          onChange={setDirectBookingId}
          onClose={() => {
            setDirectOpen(false);
            setDirectError(null);
            updateUrl({ booking: null });
          }}
          onSubmit={() => void startDirectThread()}
        />
      )}
    </section>
  );
}

/**
 * VAY-2745: the line under the title, "7 need a reply · 2 unread". The unread part is left out at
 * 0; until the counts arrive the line keeps its height, so the page doesn't move.
 */
function InboxSubtitle({
  counts,
  unread,
}: {
  counts: AttentionCounts | null;
  unread: number | null;
}) {
  const { t } = useTranslation();
  if (!counts) return <span aria-hidden="true">{"\u00a0"}</span>;
  return <span>{inboxSubtitle(counts.needsAttention, unread, t)}</span>;
}

/**
 * The card's top row (VAY-2745): Reservations' underlined tabs on the left, search and filters on
 * the right. Below 1280px the filters take their own row under the tabs.
 */
function InboxToolbar(props: {
  className?: string;
  search: string;
  onSearch: (value: string) => void;
  unreadOnly: boolean;
  channel: InboxChannel | "";
  assignee: string;
  staff: PmsStaffMember[];
  onFilter: (key: string, value: string) => void;
  attentionState: InboxAttentionState;
  counts: AttentionCounts | null;
  onAttention: (value: InboxAttentionState) => void;
}) {
  const { t } = useTranslation();
  const control =
    "min-h-10 rounded-lg border border-gray-200 bg-white text-base outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20 sm:text-sm md:min-h-9";
  return (
    <div
      className={cn(
        "shrink-0 border-b border-gray-200 min-[1280px]:flex min-[1280px]:items-center min-[1280px]:justify-between min-[1280px]:gap-4 min-[1280px]:px-4",
        props.className,
      )}
    >
      {/* VAY-2650: one list with three tabs; counts on Needs reply and Snoozed only (pick D1). */}
      <nav
        aria-label={t("inbox.attentionNavigation")}
        className="scrollbar-hide flex items-center gap-1 overflow-x-auto border-b border-gray-200 px-1 min-[1280px]:-ml-3 min-[1280px]:self-end min-[1280px]:border-b-0 min-[1280px]:px-0"
      >
        {INBOX_TABS.map((tab) => {
          const active = props.attentionState === tab.value;
          const count =
            tab.value === "needs_attention"
              ? props.counts?.needsAttention
              : tab.value === "follow_up"
                ? props.counts?.followUp
                : undefined;
          return (
            <button
              key={tab.value}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => props.onAttention(tab.value)}
              className={cn(
                "relative shrink-0 whitespace-nowrap px-3 py-2.5 text-sm transition-colors",
                active ? "font-semibold text-gray-900" : "text-gray-400 hover:text-gray-600",
              )}
            >
              {t(tab.labelKey)}
              {count != null && count > 0 && (
                <span className={cn("ml-1 text-xs", active ? "text-gray-500" : "text-gray-400")}>
                  ({count})
                </span>
              )}
              {active && (
                <span className="absolute -bottom-px left-0 right-0 h-0.5 rounded-full bg-primary-600" />
              )}
            </button>
          );
        })}
      </nav>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 md:px-4 min-[1280px]:flex-nowrap min-[1280px]:px-0 min-[1280px]:py-2">
        <label className="relative block w-full md:w-64 min-[1280px]:w-56">
          <span className="sr-only">{t("inbox.searchConversations")}</span>
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={props.search}
            onChange={(event) => props.onSearch(event.target.value)}
            placeholder={t("inbox.searchConversations")}
            autoComplete="off"
            className={cn(control, "w-full py-1.5 pl-9 pr-3 placeholder:text-gray-400")}
          />
        </label>
        <div className="grid w-full grid-cols-3 gap-1.5 md:flex md:w-auto md:gap-2">
          <button
            type="button"
            aria-pressed={props.unreadOnly}
            onClick={() => props.onFilter("unread", props.unreadOnly ? "" : "true")}
            className={filterClass(props.unreadOnly)}
          >
            <FunnelIcon className="h-3.5 w-3.5" />
            {t("inbox.unread")}
          </button>
          <select
            aria-label={t("inbox.channel")}
            value={props.channel}
            onChange={(event) => props.onFilter("channel", event.target.value)}
            className={cn(control, "min-w-0 px-2 text-gray-600")}
          >
            <option value="">{t("inbox.allChannels")}</option>
            {Object.entries(INBOX_CHANNELS).map(([value, entry]) => (
              <option key={value} value={value}>
                {t(entry.filterLabelKey)}
              </option>
            ))}
          </select>
          <select
            aria-label={t("inbox.assignee")}
            value={props.assignee}
            onChange={(event) => props.onFilter("assignee", event.target.value)}
            className={cn(control, "min-w-0 px-2 text-gray-600")}
          >
            <option value="">{t("inbox.anyone")}</option>
            <option value="me">{t("inbox.me")}</option>
            <option value="unassigned">{t("inbox.unassigned")}</option>
            {props.staff.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name || member.email}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

const ThreadQueue = function ThreadQueue(
  {
    threads,
    selectedThreadId,
    loading,
    appending,
    error,
    nextCursor,
    attentionState,
    today,
    timezone,
    onOpen,
    onRetry,
    onLoadMore,
  }: {
    threads: InboxThread[];
    selectedThreadId: string | null;
    loading: boolean;
    appending: boolean;
    error: ReturnType<typeof inboxError> | null;
    nextCursor: string | null;
    attentionState: InboxAttentionState;
    /** The property's calendar day, for "the stay has ended". */
    today: string;
    /** The property's time zone, for the Snoozed rows' "Until" date. */
    timezone: string;
    onOpen: (id: string) => void;
    onRetry: () => void;
    onLoadMore: () => void;
  },
  ref: ForwardedRef<HTMLDivElement>,
) {
  const { t, locale } = useTranslation();
  if (loading) return <QueueSkeleton />;
  if (error) return <PaneError error={error} onRetry={onRetry} />;
  if (!threads.length) return <EmptyQueue state={attentionState} />;
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto">
      {threads.map((thread) => {
        const selected = selectedThreadId === thread.id;
        const unread = thread.unreadCount > 0;
        return (
          // VAY-2650: three short lines: name and time, channel and stay with one chip, preview.
          <button
            key={thread.id}
            data-thread-id={thread.id}
            type="button"
            aria-current={selected ? "true" : undefined}
            aria-label={t("inbox.threadAriaLabel", {
              guestName: inboxGuestName(thread),
              source: inboxSourceLabel(thread),
              unreadCount: thread.unreadCount,
            })}
            aria-describedby={`inbox-row-${thread.id}`}
            onClick={() => onOpen(thread.id)}
            className={cn(
              "relative grid w-full grid-cols-[34px_minmax(0,1fr)] gap-2.5 border-b border-gray-100 px-3.5 py-2.5 text-left outline-none transition hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-600",
              selected && "bg-primary-50 hover:bg-primary-50",
            )}
          >
            <span
              aria-hidden="true"
              className="grid h-[34px] w-[34px] place-items-center rounded-full bg-gray-100 text-xs font-bold text-gray-700"
            >
              {initials(inboxGuestName(thread))}
            </span>
            <span className="min-w-0">
              <span className="flex items-baseline gap-2">
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-sm",
                    unread ? "font-bold text-gray-900" : "font-medium text-gray-800",
                  )}
                >
                  {inboxGuestName(thread)}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-[11px]",
                    unread ? "font-semibold text-primary-600" : "text-gray-400",
                  )}
                >
                  {formatInboxTime(thread.activityAt, undefined, locale)}
                </span>
              </span>
              {/* Read out after the row's name: the stay, the preview and the chip. VAY-2745: the
                  chip sits beside the preview, so it never cuts off the stay's dates. */}
              <span id={`inbox-row-${thread.id}`} className="contents">
                <span className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-[11.5px] text-gray-500">
                  <SourceDot thread={thread} />
                  <span className="min-w-0 flex-1 truncate">
                    {inboxStayLabel(thread, locale, t("inbox.stayInquiry"))}
                  </span>
                </span>
                <span className="mt-0.5 flex items-center gap-2">
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-xs",
                      unread ? "font-medium text-gray-800" : "text-gray-500",
                    )}
                  >
                    {inboxPreview(thread)}
                  </span>
                  {thread.lastMessage.hasAttachments && (
                    <PaperClipIcon
                      className="h-3.5 w-3.5 shrink-0 text-gray-400"
                      aria-label={t("inbox.hasAttachment")}
                    />
                  )}
                  <RowChip thread={thread} today={today} timezone={timezone} />
                  {unread && (
                    <span className="shrink-0 rounded-full bg-primary-600 px-1.5 text-[10px] font-bold leading-4 text-white">
                      {thread.unreadCount}
                    </span>
                  )}
                </span>
              </span>
            </span>
          </button>
        );
      })}
      {nextCursor && (
        <button
          type="button"
          disabled={appending}
          onClick={onLoadMore}
          className="m-3 min-h-11 w-[calc(100%-1.5rem)] rounded-md border border-gray-200 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
        >
          {appending ? t("inbox.loading") : t("inbox.loadMoreConversations")}
        </button>
      )}
    </div>
  );
};
const ForwardedThreadQueue = forwardRef(ThreadQueue);

const CHIP_TONES = {
  ai: "bg-primary-50 text-primary-600",
  warn: "bg-amber-50 text-amber-800",
  ok: "bg-emerald-50 text-emerald-800",
  grey: "bg-gray-100 text-gray-600",
  line: "border border-gray-200 bg-white text-gray-600",
} as const;

function Chip({ tone, children }: { tone: keyof typeof CHIP_TONES; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4",
        CHIP_TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

/**
 * VAY-2650: a row's one status chip, most urgent first. A Snoozed row says until when, in the hotel's
 * time; a Done row shows none; an Instagram chat otherwise says who answers.
 */
function RowChip({
  thread,
  today,
  timezone,
}: {
  thread: InboxThread;
  today: string;
  timezone: string;
}) {
  const { t, locale } = useTranslation();
  const status = inboxRowStatus(thread, today);
  if (status?.kind === "snoozed")
    return (
      <Chip tone="line">
        <ClockIcon className="h-3 w-3" aria-hidden="true" />
        {t("inbox.chipSnoozedUntil", { date: formatInboxDate(status.until, locale, timezone) })}
      </Chip>
    );
  if (thread.attentionState === "done") return null;
  // VAY-2692: Concierge asked for dates, but the guest may already be staying.
  if (thread.concierge?.answering === "concierge" && thread.concierge.checkGuest)
    return <Chip tone="warn">{t("inbox.conciergeCheckGuest")}</Chip>;
  if (thread.concierge && thread.concierge.answering !== "off")
    return (
      <Chip tone="grey">
        {t(
          thread.concierge.answering === "concierge"
            ? "inbox.answeredByConcierge"
            : "inbox.answeredByTeam",
        )}
      </Chip>
    );
  switch (status?.kind) {
    case "ai_draft":
      return (
        <Chip tone="ai">
          <SparklesIcon className="h-3 w-3" aria-hidden="true" />
          {t("inbox.chipAiDraft")}
        </Chip>
      );
    case "unanswered": {
      const wait = status.since ? inboxWait(status.since) : null;
      return (
        <Chip tone="warn">
          {wait ? t(WAIT_KEYS[wait.unit], { count: wait.count }) : t("inbox.chipUnansweredNotSent")}
        </Chip>
      );
    }
    case "no_reply_needed":
      return <Chip tone="ok">{t("inbox.chipNoReplyNeeded")}</Chip>;
    case "waiting_on_guest":
      return <Chip tone="grey">{t("inbox.chipWaitingOnGuest")}</Chip>;
    default:
      return null;
  }
}

const WAIT_KEYS = {
  minutes: "inbox.chipUnansweredMinutes",
  hours: "inbox.chipUnansweredHours",
  days: "inbox.chipUnansweredDays",
} as const;

/** Stored booking statuses the guest panel names as they are, since the stay isn't settled yet
 * (0005_booking_checkout.sql); the dates would say "Upcoming". */
const PANEL_WAITING_STATUS_KEYS: Record<string, string> = {
  draft: "bookings.statusPending",
  pending_payment: "bookings.statusAwaitingPayment",
};

const STAY_STATUS: Record<
  Exclude<InboxStayStatus, null>,
  { labelKey: string; tone: keyof typeof CHIP_TONES }
> = {
  inquiry: { labelKey: "inbox.stayInquiry", tone: "grey" },
  cancelled: { labelKey: "inbox.stayCancelled", tone: "warn" },
  no_show: { labelKey: "inbox.stayNoShow", tone: "warn" },
  arrives_today: { labelKey: "inbox.stayArrivesToday", tone: "ai" },
  arrives_tomorrow: { labelKey: "inbox.stayArrivesTomorrow", tone: "ai" },
  in_house: { labelKey: "inbox.stayInHouse", tone: "ok" },
  checked_out: { labelKey: "inbox.stayCheckedOut", tone: "grey" },
  upcoming: { labelKey: "inbox.stayUpcoming", tone: "ai" },
};

/** The header's second line: the stay's dates, room and booking number. */
function headerDetails(thread: InboxThread, language: string): string[] {
  const context = thread.conversationContext;
  if (thread.concierge) return [inboxContextLabel(thread)];
  if (context.state === "linked")
    return [
      formatInboxStayDates(context.stay.checkIn, context.stay.checkOut, language, true),
      context.stay.roomName ?? "",
      context.reference,
    ].filter(Boolean);
  if (context.state === "inquiry")
    return [
      context.arrivalDate && context.departureDate
        ? formatInboxStayDates(context.arrivalDate, context.departureDate, language, true)
        : "",
      context.sourceReference,
    ].filter(Boolean);
  return [inboxContextLabel(thread)];
}

function ConversationHeader(
  props: {
    thread: InboxThread;
    canReply: boolean;
    staff: PmsStaffMember[];
    selfMembershipId: string | null;
    mutationBusy: string | null;
    providerActionAvailable: boolean;
    providerCloseAvailable: boolean;
    onProviderClose: () => void;
    providerActionPending: boolean;
    timezone: string;
    today: string;
    onBack: () => void;
    onContext: () => void;
    onDone: () => void;
    onSnooze: (value: string) => void;
    onSnoozePick: () => void;
    onReopen: () => void;
    onAssign: (id: string) => void;
    onNoReplyNeeded: () => void;
    onCopyLink: () => void;
  },
  ref: ForwardedRef<HTMLHeadingElement>,
) {
  const { t, locale } = useTranslation();
  const [menu, setMenu] = useState<"more" | "snooze" | null>(null);
  const { triggerRef: moreTriggerRef, panelRef: morePanelRef } = usePopoverFocus(menu === "more");
  const { triggerRef: snoozeTriggerRef, panelRef: snoozePanelRef } = usePopoverFocus(
    menu === "snooze",
  );
  const thread = props.thread;
  const done = thread.attentionState === "done";
  const stayStatus = inboxStayStatus(thread.conversationContext, props.today);
  const assigned = thread.assignedTo;
  const bookingId =
    thread.conversationContext.state === "linked" ? thread.conversationContext.bookingId : null;
  const snoozeOptions = useMemo(
    () => (menu === "snooze" ? snoozeChoices(props.timezone, locale) : []),
    [locale, menu, props.timezone],
  );
  const closeMenu = () => setMenu(null);
  const menuItem =
    "flex min-h-10 w-full flex-col justify-center rounded-md px-3 py-1.5 text-left text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:text-gray-400";
  return (
    <header className="shrink-0 border-b border-gray-200 bg-white px-3 py-2.5 sm:px-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
        <button
          type="button"
          onClick={props.onBack}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 md:hidden"
          aria-label={t("inbox.backToInbox")}
        >
          <ArrowLeftIcon className="h-5 w-5" />
        </button>
        <h2
          ref={ref}
          tabIndex={-1}
          className="min-w-0 flex-[1_1_9rem] truncate text-[15px] font-bold text-gray-950 outline-none"
        >
          {inboxGuestName(thread)}
        </h2>
        <button
          type="button"
          onClick={props.onContext}
          className="min-h-10 shrink-0 rounded-md px-2 text-xs font-semibold text-gray-600 hover:bg-gray-100 md:min-h-9 min-[1280px]:hidden"
        >
          {t("inbox.guestAndStay")}
        </button>
        {props.canReply && (
          // The buttons scroll sideways on a narrow screen; the menus sit outside that row, so they
          // aren't clipped (VAY-2155).
          <div className="relative flex w-full min-w-0 items-center gap-1.5 sm:ml-auto sm:w-auto">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto sm:flex-none">
              <div
                className="relative flex h-10 shrink-0 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 focus-within:border-primary-600 hover:bg-gray-50 md:h-9"
                title={
                  assigned
                    ? t("inbox.assignedTo", { name: assigned.displayName })
                    : t("inbox.assignConversation")
                }
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid h-5 w-5 place-items-center rounded-full text-[9px] font-bold",
                    assigned
                      ? "bg-[#C7D2FE] text-[#1E3A8A]"
                      : "border border-dashed border-gray-400 text-gray-400",
                  )}
                >
                  {assigned ? initials(assigned.displayName) : <UserIcon className="h-3 w-3" />}
                </span>
                <ChevronDownIcon aria-hidden="true" className="h-3 w-3 text-gray-400" />
                <select
                  aria-label={t("inbox.assignConversation")}
                  value={assigned?.membershipId ?? ""}
                  disabled={props.mutationBusy === "assign"}
                  onChange={(event) => props.onAssign(event.target.value)}
                  className="absolute inset-0 cursor-pointer text-base opacity-0"
                >
                  <option value="">{t("inbox.unassigned")}</option>
                  {props.selfMembershipId && (
                    <option value={props.selfMembershipId}>
                      {t("inbox.me")}
                      {props.staff.find((member) => member.id === props.selfMembershipId)?.name
                        ? ` · ${props.staff.find((member) => member.id === props.selfMembershipId)?.name}`
                        : ""}
                    </option>
                  )}
                  {props.staff
                    .filter((member) => member.id !== props.selfMembershipId)
                    .map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name || member.email}
                      </option>
                    ))}
                </select>
              </div>
              {!done && (
                // aria-disabled, not disabled: focus comes back here when the menu closes.
                <button
                  ref={snoozeTriggerRef}
                  type="button"
                  aria-expanded={menu === "snooze"}
                  aria-disabled={props.mutationBusy === "follow-up" || undefined}
                  onClick={() => {
                    if (props.mutationBusy !== "follow-up")
                      setMenu((open) => (open === "snooze" ? null : "snooze"));
                  }}
                  className="flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-600 hover:bg-gray-50 aria-disabled:opacity-50 md:min-h-9"
                >
                  <ClockIcon className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">
                    {props.mutationBusy === "follow-up" ? t("inbox.saving") : t("inbox.snooze")}
                  </span>
                </button>
              )}
              {done ? (
                <ActionButton
                  label={t("common.reopen")}
                  busy={props.mutationBusy === "reopen"}
                  onClick={props.onReopen}
                />
              ) : (
                <button
                  type="button"
                  aria-keyshortcuts="E"
                  title={t("inbox.markDoneShortcut")}
                  disabled={props.mutationBusy === "done"}
                  onClick={props.onDone}
                  className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 md:min-h-9"
                >
                  <CheckIcon className="h-4 w-4" aria-hidden="true" />
                  {props.mutationBusy === "done" ? t("inbox.saving") : t("inbox.markDone")}
                  <kbd
                    aria-hidden="true"
                    className="hidden rounded border border-gray-200 bg-gray-50 px-1 font-sans text-[10px] leading-[14px] text-gray-500 md:inline"
                  >
                    E
                  </kbd>
                </button>
              )}
            </div>
            <button
              ref={moreTriggerRef}
              type="button"
              aria-label={t("inbox.moreConversationActions")}
              aria-expanded={menu === "more"}
              onClick={() => setMenu((open) => (open === "more" ? null : "more"))}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 md:h-9 md:w-9"
            >
              <EllipsisHorizontalIcon className="h-5 w-5" />
            </button>
            {menu === "snooze" && (
              <div
                ref={snoozePanelRef}
                data-inbox-menu
                onKeyDown={(event) => trapFocus(event, snoozePanelRef.current, closeMenu)}
                className="absolute right-0 top-full z-30 mt-1 w-64 rounded-lg border border-gray-200 bg-white p-2 shadow-lg"
              >
                <p className="px-3 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  {t("inbox.snoozeUntil")}
                </p>
                {snoozeOptions.map((option) => (
                  <button
                    key={option.labelKey}
                    type="button"
                    onClick={() => {
                      closeMenu();
                      props.onSnooze(option.value);
                    }}
                    className={menuItem}
                  >
                    <span>{t(option.labelKey)}</span>
                    <span className="font-normal text-gray-500">{option.when}</span>
                  </button>
                ))}
                <hr className="my-1 border-gray-100" />
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    props.onSnoozePick();
                  }}
                  className={menuItem}
                >
                  {t("inbox.snoozePick")}
                </button>
              </div>
            )}
            {menu === "more" && (
              <div
                ref={morePanelRef}
                data-inbox-menu
                onKeyDown={(event) => trapFocus(event, morePanelRef.current, closeMenu)}
                className="absolute right-0 top-full z-30 mt-1 w-64 rounded-lg border border-gray-200 bg-white p-2 shadow-lg"
              >
                {props.providerCloseAvailable && (
                  <button
                    type="button"
                    disabled={props.providerActionPending}
                    onClick={() => {
                      closeMenu();
                      props.onProviderClose();
                    }}
                    className={menuItem}
                  >
                    {t("inbox.providerClose")}
                  </button>
                )}
                {props.providerActionAvailable && (
                  <>
                    <button
                      type="button"
                      disabled={props.providerActionPending}
                      onClick={() => {
                        closeMenu();
                        props.onNoReplyNeeded();
                      }}
                      className={menuItem}
                    >
                      {props.providerActionPending
                        ? t("inbox.updatingBookingCom")
                        : t("inbox.bookingComNoReplyNeeded")}
                    </button>
                    <p className="px-3 pb-2 text-[11px] leading-4 text-gray-500">
                      {t("inbox.bookingComUpdateExplanation")}
                    </p>
                  </>
                )}
                {bookingId && (
                  <Link href={`/bookings/${encodeURIComponent(bookingId)}`} className={menuItem}>
                    {t("inbox.openBooking")}
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    props.onCopyLink();
                  }}
                  className={menuItem}
                >
                  {t("inbox.copyConversationLink")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-gray-500">
        {stayStatus && (
          <Chip tone={STAY_STATUS[stayStatus].tone}>{t(STAY_STATUS[stayStatus].labelKey)}</Chip>
        )}
        <SourceDot thread={thread} />
        <span>{inboxSourceLabel(thread)}</span>
        {headerDetails(thread, locale).map((detail, index) => (
          <span key={index} className="contents">
            <span aria-hidden="true">·</span>
            <span>{detail}</span>
          </span>
        ))}
        {thread.concierge
          ? // Instagram: the bar under the chat says who answers; no reply state here.
            thread.concierge.accountUsername && (
              <>
                <span aria-hidden="true">·</span>
                <span>{t("inbox.instagramTo", { account: thread.concierge.accountUsername })}</span>
              </>
            )
          : // The reply box says where a reply goes (VAY-2650); the header only warns when it can't.
            thread.replyRoute.state !== "ready" && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700">{t("inbox.replyHeld")}</span>
              </>
            )}
      </p>
    </header>
  );
}
const ForwardedConversationHeader = forwardRef(ConversationHeader);

function ConversationTimeline(
  props: {
    timeline: InboxTimelineItem[];
    previousCursor: string | null;
    earlierLoading: boolean;
    summary: InboxAssistanceResponse | null;
    latestInboundId: string | null;
    translations: Record<string, InboxAssistanceResponse>;
    assistBusy: string | null;
    canAssist: boolean;
    onLoadEarlier: () => void;
    onDismissSummary: () => void;
    onDismissTranslation: (id: string) => void;
    onTranslate: (message: InboxMessage) => void;
    onCopyToDraft: (text: string) => void;
    /** Instagram chats: the guest's name on their messages (they carry none). */
    guestName?: string;
    /** The conversation's channel: long hotel messages sent in it, outside vayada, fold (B1). */
    sourceThread: Pick<InboxThread, "channel" | "providerChannel">;
  },
  ref: ForwardedRef<HTMLDivElement>,
) {
  const { t, locale } = useTranslation();
  let lastDate = "";
  const unreadBoundaryId = props.timeline.find(
    (item): item is Extract<InboxTimelineItem, { kind: "message" }> =>
      item.kind === "message" &&
      item.message.direction === "inbound" &&
      item.message.readAt === null,
  )?.message.id;
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5">
      {props.summary && (
        <AssistedBlock
          label={t("inbox.aiAssistedSummary")}
          response={props.summary}
          stale={Boolean(
            props.latestInboundId && props.summary.basedThroughMessageId !== props.latestInboundId,
          )}
          onDismiss={props.onDismissSummary}
        />
      )}
      {props.previousCursor && (
        <div className="mb-4 text-center">
          <button
            type="button"
            disabled={props.earlierLoading}
            onClick={props.onLoadEarlier}
            className="min-h-11 rounded-md px-3 text-xs font-semibold text-primary-600 hover:bg-blue-50"
          >
            {props.earlierLoading ? t("inbox.loading") : t("inbox.loadEarlierMessages")}
          </button>
        </div>
      )}
      {!props.timeline.length ? (
        <div className="flex min-h-[220px] items-center justify-center text-center">
          <div>
            <EnvelopeIcon className="mx-auto h-8 w-8 text-gray-300" />
            <p className="mt-3 text-sm font-semibold text-gray-700">{t("inbox.noMessagesYet")}</p>
            <p className="mt-1 text-xs text-gray-500">{t("inbox.startConversationBelow")}</p>
          </div>
        </div>
      ) : (
        props.timeline.map((item) => {
          const occurredAt =
            item.kind === "message" ? item.message.occurredAt : item.note.occurredAt;
          const date = formatInboxDate(occurredAt, locale);
          const showDate = date !== lastDate;
          lastDate = date;
          return (
            <div key={`${item.kind}-${item.kind === "message" ? item.message.id : item.note.id}`}>
              {showDate && (
                <div className="my-4 flex items-center gap-2.5 text-[11px] font-semibold text-gray-400">
                  <span className="h-px flex-1 bg-gray-200" />
                  <span>{date}</span>
                  <span className="h-px flex-1 bg-gray-200" />
                </div>
              )}
              {item.kind === "message" && item.message.id === unreadBoundaryId && (
                <div
                  role="separator"
                  aria-label={t("inbox.unreadMessages")}
                  className="my-4 flex items-center gap-3 text-[10px] font-semibold uppercase tracking-wider text-primary-600"
                >
                  <span className="h-px flex-1 bg-[#C7D2FE]" />
                  <span>{t("inbox.unread")}</span>
                  <span className="h-px flex-1 bg-[#C7D2FE]" />
                </div>
              )}
              {item.kind === "internal_note" ? (
                <InternalNoteItem note={item.note} />
              ) : inboxFoldsMessage(item.message, props.sourceThread.channel) ? (
                <FoldedMessage message={item.message} sourceThread={props.sourceThread} />
              ) : (
                <MessageItem
                  message={item.message}
                  guestName={props.guestName}
                  translation={props.translations[item.message.id]}
                  translateBusy={props.assistBusy === `translate_message-${item.message.id}`}
                  canTranslate={props.canAssist}
                  onTranslate={() => props.onTranslate(item.message)}
                  onDismissTranslation={() => props.onDismissTranslation(item.message.id)}
                  onCopyToDraft={() => item.message.text && props.onCopyToDraft(item.message.text)}
                />
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
const ForwardedConversationTimeline = forwardRef(ConversationTimeline);

/**
 * VAY-2650 (pick B1): a long message the hotel sent in Booking.com (or another channel's own tools),
 * such as its automatic check-in details, folded to its first line until opened.
 */
function FoldedMessage({
  message,
  sourceThread,
}: {
  message: InboxMessage;
  sourceThread: Pick<InboxThread, "channel" | "providerChannel">;
}) {
  const { t, locale } = useTranslation();
  const [open, setOpen] = useState(false);
  const text = message.text?.trim() ?? "";
  const firstLine = text.split("\n").find((line) => line.trim()) ?? text;
  return (
    <article className="mb-3 ml-auto max-w-[88%] rounded-xl border border-dashed border-gray-300 bg-white px-3 py-2 md:max-w-[72%]">
      <div className="flex items-center gap-1.5 text-[11px] text-gray-500">
        <SourceDot thread={sourceThread} />
        <span className="font-semibold text-gray-600">
          {t("inbox.sentIn", { channel: inboxSourceLabel(sourceThread) })}
        </span>
        <span>· {formatInboxDateTime(message.occurredAt, locale)}</span>
      </div>
      {open ? (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-gray-800">
          {text}
        </p>
      ) : (
        <p className="mt-1 truncate text-[13px] text-gray-700">{firstLine}</p>
      )}
      {open && message.attachments.length > 0 && <MessageAttachments message={message} />}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="mt-1 min-h-8 text-xs font-semibold text-primary-600 hover:underline"
      >
        {open ? t("inbox.showLess") : t("inbox.showFullMessage")}
      </button>
    </article>
  );
}

function MessageAttachments({ message }: { message: InboxMessage }) {
  const { t } = useTranslation();
  return (
    <div className="mt-2 space-y-1.5">
      {message.attachments.map((attachment) =>
        attachment.availability === "available" && attachment.accessPath ? (
          <a
            key={attachment.id}
            href={attachment.accessPath}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 items-center gap-2 rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-700 hover:border-primary-600"
          >
            <PaperClipIcon className="h-4 w-4" />
            <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
            <span className="text-gray-400">{formatFileSize(attachment.size)}</span>
          </a>
        ) : attachment.availability === "available" ? (
          <div
            key={attachment.id}
            className="flex min-h-11 items-center gap-2 rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-600"
          >
            <PaperClipIcon className="h-4 w-4" />
            <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
            <span>{t("inbox.attachmentAccepted")}</span>
          </div>
        ) : (
          <div
            key={attachment.id}
            aria-disabled="true"
            className="flex min-h-11 items-center gap-2 rounded-md border border-gray-200 bg-gray-50 px-2.5 text-xs text-gray-400"
          >
            <PaperClipIcon className="h-4 w-4" />
            {t("inbox.fileUnavailable")}
          </div>
        ),
      )}
    </div>
  );
}

function MessageItem({
  message,
  guestName,
  translation,
  translateBusy,
  canTranslate,
  onTranslate,
  onDismissTranslation,
  onCopyToDraft,
}: {
  message: InboxMessage;
  guestName?: string;
  translation?: InboxAssistanceResponse;
  translateBusy: boolean;
  canTranslate: boolean;
  onTranslate: () => void;
  onDismissTranslation: () => void;
  onCopyToDraft: () => void;
}) {
  const { t, locale } = useTranslation();
  const outbound = message.direction === "outbound";
  return (
    <article className={cn("mb-3 flex", outbound ? "justify-end" : "justify-start")}>
      <div className="max-w-[88%] md:max-w-[72%]">
        <div
          className={cn(
            // VAY-2745: on the white conversation, the guest's messages light grey, the hotel's light blue.
            "rounded-xl px-3 py-2.5 text-sm leading-6 text-gray-900",
            outbound ? "bg-primary-50" : "bg-gray-100",
          )}
        >
          <div className="mb-1 flex items-center gap-2 text-[11px] text-gray-500">
            <span className="font-semibold">
              {message.sender.type === "concierge"
                ? t("inbox.senderConcierge")
                : message.delivery?.channel === "instagram"
                  ? t("inbox.senderTeamInInstagram")
                  : message.sender.name === "You"
                    ? t("inbox.you")
                    : message.sender.name ||
                      (outbound ? t("inbox.property") : guestName || t("inbox.guest"))}
            </span>
            <span>{formatInboxDateTime(message.occurredAt, locale)}</span>
          </div>
          {message.text && <p className="whitespace-pre-wrap break-words">{message.text}</p>}
          {message.attachments.length > 0 && <MessageAttachments message={message} />}
          {!outbound && message.text && canTranslate && (
            <button
              type="button"
              disabled={translateBusy}
              onClick={onTranslate}
              className="mt-2 text-[11px] font-semibold text-primary-600 hover:underline disabled:opacity-50"
            >
              {translateBusy ? t("inbox.translating") : t("inbox.translate")}
            </button>
          )}
        </div>
        {message.delivery && (
          <DeliveryLabel
            delivery={message.delivery}
            // Instagram chats have no reply box to copy into.
            onCopy={
              message.text && message.delivery.channel !== "instagram" ? onCopyToDraft : undefined
            }
          />
        )}
        {translation && (
          <AssistedBlock
            label={t("inbox.aiAssistedTranslation")}
            response={translation}
            stale={false}
            onDismiss={onDismissTranslation}
            compact
          />
        )}
      </div>
    </article>
  );
}

function InternalNoteItem({
  note,
}: {
  note: Extract<InboxTimelineItem, { kind: "internal_note" }>["note"];
}) {
  const { t, locale } = useTranslation();
  return (
    <article className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
        <LockClosedIcon className="h-3.5 w-3.5" />
        {t("inbox.internalNoteAuthor", { author: note.author.displayName })}
        <span className="font-normal text-amber-700">
          {formatInboxDateTime(note.occurredAt, locale)}
        </span>
      </div>
      <p className="whitespace-pre-wrap leading-6">{note.text}</p>
      <p className="mt-1 text-[10px] text-amber-700">{t("inbox.staffOnlyVisibility")}</p>
    </article>
  );
}

/** VAY-2496 (decision 257): who answers an Instagram chat, instead of the reply box. */
function ConciergeBar(props: {
  concierge: NonNullable<InboxThread["concierge"]>;
  /** The chat is marked done: the "Check guest" line is answered. */
  done: boolean;
  canTakeOver: boolean;
  busy: boolean;
  error: string | null;
  onTakeOver: () => void;
}) {
  const { t, locale } = useTranslation();
  const { answering, teamActiveUntil, guestUsername } = props.concierge;
  // VAY-2692 (decision 301): until the chat is clearly a booking, taken over or marked done.
  const checkGuest = answering === "concierge" && props.concierge.checkGuest && !props.done;
  return (
    <div className="shrink-0 border-t border-gray-200 bg-white px-4 py-3">
      {props.error && (
        <p role="alert" className="mb-2 text-xs text-red-700">
          {props.error}
        </p>
      )}
      {checkGuest && (
        <p className="mb-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-sm leading-5 text-amber-800">
          <FlagIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t("inbox.conciergeCheckGuestLine")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm text-gray-700">
          {answering === "concierge"
            ? t("inbox.conciergeAnswers")
            : answering === "team" && teamActiveUntil
              ? t("inbox.conciergeTeamHasChat", { date: formatInboxDay(teamActiveUntil, locale) })
              : t("inbox.conciergeReplyInInstagram")}
        </p>
        {answering === "concierge" && props.canTakeOver && (
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onTakeOver}
            className="min-h-11 rounded-md bg-primary-600 px-3 text-xs font-semibold text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {t("inbox.takeOver")}
          </button>
        )}
        {/* The guest's profile when we may show it, otherwise the hotel's Instagram messages. */}
        <a
          href={guestUsername ? instagramProfileUrl(guestUsername) : INSTAGRAM_INBOX_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center rounded-md border border-gray-200 px-3 text-xs font-semibold text-gray-700 hover:border-primary-600"
        >
          {t("inbox.openInInstagram")}
        </a>
      </div>
    </div>
  );
}

/**
 * VAY-2650: the strip above the reply box. An AI app's draft (VAY-2527) comes first; otherwise a
 * guest's thank-you after the stay says no reply is needed (pick C1), a hint: staff mark it done.
 */
function ConversationHint(props: {
  mode: ComposerMode;
  draft: Draft;
  waitingAiDraft: InboxReplyDraft | null;
  latestInboundId: string | null;
  busy: boolean;
  /** The check-out day, when the guest's last message is a thank-you after the stay. */
  noReplyNeededSince: string | null;
  doneBusy: boolean;
  onUseAiDraft: () => void;
  onDiscardAiDraft: () => void;
  onMarkDone: () => void;
}) {
  const { t, locale } = useTranslation();
  if (props.mode !== "reply") return null;
  // VAY-2527: the AI draft in the box, or one that waits while the box holds other text.
  const aiDraftInBox = Boolean(props.draft.aiDraft && props.draft.reply.trim());
  const aiDraftWaiting = !aiDraftInBox && props.waitingAiDraft !== null;
  const staleAiDraft = Boolean(
    props.draft.aiDraft?.basedThroughMessageId &&
    props.latestInboundId &&
    props.draft.aiDraft.basedThroughMessageId !== props.latestInboundId,
  );
  const strip = (tone: "ai" | "warn" | "ok", icon: ReactNode, text: string, actions: ReactNode) => (
    <div
      className={cn(
        "mx-3 mt-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-1.5 text-xs leading-5 sm:mx-4",
        tone === "ai"
          ? "border-[#C7D2FE] bg-[#EEF2FF] text-[#1E2F8A]"
          : tone === "warn"
            ? "border-amber-200 bg-amber-50 text-amber-900"
            : "border-emerald-200 bg-emerald-50 text-emerald-900",
      )}
    >
      {icon}
      <p className="min-w-0 flex-1 font-medium">{text}</p>
      <div className="flex items-center gap-1.5">{actions}</div>
    </div>
  );
  const stripButton =
    "min-h-11 rounded-md px-2.5 text-xs font-semibold disabled:opacity-40 md:min-h-8";
  if (aiDraftInBox || aiDraftWaiting)
    return strip(
      aiDraftInBox && staleAiDraft ? "warn" : "ai",
      <SparklesIcon className="h-4 w-4 shrink-0" aria-hidden="true" />,
      aiDraftWaiting
        ? t("inbox.aiDraftWaiting")
        : staleAiDraft
          ? t("inbox.aiDraftStale")
          : t("inbox.aiDraftReview"),
      <>
        {aiDraftWaiting && (
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onUseAiDraft}
            className={cn(stripButton, "bg-primary-600 text-white hover:bg-primary-700")}
          >
            {t("inbox.aiDraftUse")}
          </button>
        )}
        <button
          type="button"
          disabled={props.busy}
          onClick={props.onDiscardAiDraft}
          className={cn(stripButton, "border border-current/20 bg-white hover:bg-gray-50")}
        >
          {t("inbox.aiDraftDiscard")}
        </button>
      </>,
    );
  if (props.noReplyNeededSince)
    return strip(
      "ok",
      <CheckIcon className="h-4 w-4 shrink-0" aria-hidden="true" />,
      t("inbox.hintNoReplyNeeded", {
        date: formatInboxCalendarDay(props.noReplyNeededSince, locale, false),
      }),
      <button
        type="button"
        disabled={props.doneBusy}
        onClick={props.onMarkDone}
        className={cn(
          stripButton,
          "inline-flex items-center gap-1 border border-emerald-200 bg-white text-emerald-900 hover:bg-emerald-50",
        )}
      >
        <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
        {t("inbox.markDone")}
      </button>,
    );
  return null;
}

function Composer(props: {
  mode: ComposerMode;
  draft: Draft;
  /** The conversation: where the reply goes and whom it answers. */
  thread: InboxThread;
  route: InboxThread["replyRoute"];
  quickReplies: InboxQuickReply[];
  busy: boolean;
  uploadName: string | null;
  assistBusy: string | null;
  assistLanguage: string;
  error: string | null;
  latestInboundId: string | null;
  onMode: (mode: ComposerMode) => void;
  onReply: (value: string) => void;
  onNote: (value: string) => void;
  onRemoveAttachment: (mediaId: string) => void;
  onAttachment: (event: ChangeEvent<HTMLInputElement>) => void;
  onQuickReply: (id: string) => void;
  onManageQuickReplies: () => void;
  onAssist: (kind: "draft_reply" | "summarize" | "translate_draft") => void;
  onAssistLanguage: (language: string) => void;
  onSubmit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { t } = useTranslation();
  const [quickOpen, setQuickOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Where focus goes when the templates close: the reply box after "/" or after picking one, so
  // typing goes on there (and a letter never reaches the E shortcut); otherwise their button.
  const quickReturnRef = useRef<HTMLElement | null>(null);
  const quickReturnTo = useCallback(() => quickReturnRef.current, []);
  const { triggerRef: quickTriggerRef, panelRef: quickPanelRef } = usePopoverFocus(
    quickOpen,
    quickReturnTo,
  );
  const isReply = props.mode === "reply";
  const value = isReply ? props.draft.reply : props.draft.note;
  const canSend = isReply
    ? props.route.state === "ready" && Boolean(value.trim() || props.draft.attachments.length)
    : Boolean(value.trim());
  const staleAssistance = Boolean(
    props.draft.assisted?.basedThroughMessageId &&
    props.latestInboundId &&
    props.draft.assisted.basedThroughMessageId !== props.latestInboundId,
  );
  const aiDraftInBox = Boolean(props.draft.aiDraft && value.trim());
  const heldRecoveryPath =
    props.route.state === "held" ? heldRouteRecoveryPath(props.route.reasonCode) : null;
  const guestFirstName = props.thread.guest.displayName?.trim().split(/\s+/)[0] ?? "";
  return (
    <div
      className={cn(
        "mt-2 shrink-0 border-t px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2.5 sm:px-4",
        isReply ? "border-gray-200 bg-white" : "border-amber-200 bg-amber-50",
      )}
    >
      <div className="mb-2 flex min-h-6 items-center gap-2 text-xs">
        {isReply ? (
          props.route.state === "ready" ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-gray-700">
              <span>{t("inbox.replyVia")}</span>
              <SourceDot thread={props.thread} />
              <span className="truncate">{inboxSourceLabel(props.thread)}</span>
            </span>
          ) : (
            <span className="min-w-0 font-semibold text-amber-800">
              {inboxRouteLabel(props.route)}
            </span>
          )
        ) : (
          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800">
            <LockClosedIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {t("inbox.onlyTeamSees")}
          </span>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={!isReply}
          onClick={() => props.onMode(isReply ? "note" : "reply")}
          className="ml-auto inline-flex min-h-10 shrink-0 items-center gap-2 font-medium text-gray-600 md:min-h-6"
        >
          {t("inbox.internalNote")}
          <span
            aria-hidden="true"
            className={cn(
              "relative h-4 w-7 rounded-full transition-colors",
              isReply ? "bg-gray-300" : "bg-amber-700",
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all",
                isReply ? "left-0.5" : "left-3.5",
              )}
            />
          </span>
        </button>
      </div>
      {isReply && props.route.state === "held" && (
        <div
          className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
          role="status"
        >
          {t("inbox.routeUnavailable")}
          {heldRecoveryPath && (
            <Link
              href={heldRecoveryPath}
              className="ml-1 font-semibold text-amber-950 underline underline-offset-2"
            >
              {t("inbox.reviewSettings")}
            </Link>
          )}
        </div>
      )}
      {isReply && (props.uploadName || props.draft.attachments.length > 0) && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {props.uploadName && (
            <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-1 text-[11px] text-gray-600">
              <ArrowPathIcon className="mr-1 inline h-3 w-3 animate-spin" />
              {t("inbox.preparingAttachment", { filename: props.uploadName })}
            </span>
          )}
          {props.draft.attachments.map((attachment) => (
            <span
              key={attachment.mediaId}
              className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-1 text-[11px] text-gray-700"
            >
              <PaperClipIcon className="h-3 w-3" />
              <span className="max-w-40 truncate">{attachment.filename}</span>
              <button
                type="button"
                onClick={() => props.onRemoveAttachment(attachment.mediaId)}
                aria-label={t("inbox.removeAttachment", { filename: attachment.filename })}
              >
                <XMarkIcon className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      {isReply && props.draft.assisted && !aiDraftInBox && (
        <div
          className={cn(
            "mb-1 text-[11px] font-medium",
            staleAssistance ? "text-amber-700" : "text-violet-700",
          )}
        >
          <SparklesIcon className="mr-1 inline h-3.5 w-3.5" />
          {staleAssistance ? t("inbox.assistedDraftStale") : t("inbox.assistedDraftReview")}
        </div>
      )}
      <label className="block">
        <span className="sr-only">{isReply ? t("inbox.reply") : t("inbox.internalNote")}</span>
        <textarea
          ref={textareaRef}
          rows={2}
          value={value}
          onChange={(event) =>
            isReply ? props.onReply(event.target.value) : props.onNote(event.target.value)
          }
          onKeyDown={(event) => {
            // "/" in an empty reply box opens the templates.
            if (isReply && event.key === "/" && !value && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              quickReturnRef.current = textareaRef.current;
              setQuickOpen(true);
              return;
            }
            props.onKeyDown(event);
          }}
          placeholder={
            !isReply
              ? t("inbox.privateNotePlaceholder")
              : guestFirstName
                ? t("inbox.writeReplyTo", { name: guestFirstName })
                : t("inbox.writeReply")
          }
          className={cn(
            "max-h-36 min-h-[56px] w-full resize-y rounded-lg border bg-white px-3 py-2 text-base leading-5 outline-none focus:ring-2 sm:text-sm",
            isReply
              ? "border-gray-200 focus:border-primary-600 focus:ring-primary-600/15"
              : "border-amber-300 focus:border-amber-600 focus:ring-amber-200",
          )}
        />
      </label>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {isReply && (
          <div className="relative">
            <button
              ref={quickTriggerRef}
              type="button"
              aria-expanded={quickOpen}
              onClick={() => {
                quickReturnRef.current = null;
                setQuickOpen((open) => !open);
              }}
              className="toolButton"
            >
              {t("inbox.quickReplies")} <ChevronDownIcon className="h-3 w-3" />
            </button>
            {quickOpen && (
              <div
                ref={quickPanelRef}
                data-inbox-menu
                onKeyDown={(event) =>
                  trapFocus(event, quickPanelRef.current, () => setQuickOpen(false))
                }
                className="absolute bottom-full left-0 z-30 mb-1 w-64 rounded-lg border border-gray-200 bg-white p-1.5 shadow-xl"
              >
                {props.quickReplies.length ? (
                  props.quickReplies.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        quickReturnRef.current = textareaRef.current;
                        setQuickOpen(false);
                        props.onQuickReply(item.id);
                      }}
                      className="block w-full rounded-md px-2.5 py-2 text-left text-xs hover:bg-gray-50"
                    >
                      <span className="block font-semibold text-gray-800">{item.name}</span>
                      <span className="mt-0.5 line-clamp-2 text-gray-500">{item.text}</span>
                    </button>
                  ))
                ) : (
                  <p className="px-2.5 py-2 text-xs text-gray-500">{t("inbox.noQuickReplies")}</p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setQuickOpen(false);
                    props.onManageQuickReplies();
                  }}
                  className="mt-1 w-full border-t border-gray-100 px-2.5 py-2 text-left text-xs font-semibold text-primary-600"
                >
                  {t("inbox.manageQuickReplies")}
                </button>
              </div>
            )}
          </div>
        )}
        {isReply && INBOX_AI_ASSISTANCE && (
          <>
            <button
              type="button"
              disabled={!props.latestInboundId || Boolean(props.assistBusy)}
              onClick={() => props.onAssist("draft_reply")}
              className="toolButton"
            >
              <SparklesIcon className="h-3.5 w-3.5" />
              {t("inbox.draftReply")}
            </button>
            <button
              type="button"
              disabled={!props.draft.reply.trim() || Boolean(props.assistBusy)}
              onClick={() => props.onAssist("translate_draft")}
              className="toolButton"
            >
              {t("inbox.translateDraft")}
            </button>
            <button
              type="button"
              disabled={!props.latestInboundId || Boolean(props.assistBusy)}
              onClick={() => props.onAssist("summarize")}
              className="toolButton"
            >
              {t("inbox.summarize")}
            </button>
            <select
              aria-label={t("inbox.assistanceLanguage")}
              value={props.assistLanguage}
              onChange={(event) => props.onAssistLanguage(event.target.value)}
              className="min-h-10 rounded-md border border-gray-200 bg-white px-2 text-base font-semibold text-gray-600 outline-none sm:text-xs md:min-h-8"
            >
              {ASSISTANCE_LANGUAGES.map(({ value: language, labelKey }) => (
                <option key={language} value={language}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </>
        )}
        {isReply && (
          <label
            className={cn(
              "toolButton min-w-11 cursor-pointer justify-center px-2 focus-within:ring-2 focus-within:ring-primary-600/30 md:min-w-0",
              props.uploadName && "cursor-not-allowed opacity-50",
            )}
          >
            <PaperClipIcon className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">{t("inbox.attach")}</span>
            <input
              type="file"
              disabled={Boolean(props.uploadName)}
              accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,application/pdf"
              onChange={props.onAttachment}
              className="sr-only"
            />
          </label>
        )}
        <span className="flex-1" />
        {isReply && (
          <span className="hidden text-[11px] text-gray-400 sm:inline">
            {t("inbox.keyboardShortcutSend")}
          </span>
        )}
        <button
          type="button"
          disabled={!canSend || props.busy}
          onClick={props.onSubmit}
          className={cn(
            "flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-3.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 md:min-h-9",
            isReply ? "bg-primary-600 hover:bg-primary-700" : "bg-amber-700 hover:bg-amber-800",
          )}
        >
          {isReply && <PaperAirplaneIcon className="h-4 w-4" />}
          {props.busy ? t("inbox.saving") : isReply ? t("inbox.send") : t("inbox.addNote")}
        </button>
      </div>
      {props.error && (
        <p role="alert" className="mt-1.5 text-xs text-rose-700">
          {props.error}
        </p>
      )}
    </div>
  );
}

function ContextDrawer({
  thread,
  today,
  data,
  onClose,
}: {
  thread: InboxThread;
  today: string;
  data: GuestPanelData | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => previous?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <button
        type="button"
        className="absolute inset-0 h-full w-full bg-black/40"
        aria-label={t("inbox.closeGuestAndStay")}
        onClick={onClose}
      />
      {/* A sheet from the bottom on a phone, a panel from the side from 768px (pick G1). */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("inbox.guestAndStayDialog")}
        tabIndex={-1}
        onKeyDown={(event) => trapFocus(event, panelRef.current, onClose)}
        className="absolute inset-x-0 bottom-0 flex max-h-[85vh] flex-col rounded-t-2xl bg-white shadow-2xl outline-none md:inset-x-auto md:inset-y-0 md:right-0 md:max-h-none md:w-full md:max-w-[400px] md:rounded-none"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-gray-200 px-4 md:h-16">
          <h2 className="text-sm font-bold text-gray-950">{t("inbox.guestAndStay")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("inbox.closeGuestAndStay")}
            className="flex h-11 w-11 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
        <ConversationContext key={thread.id} thread={thread} today={today} data={data} />
      </div>
    </div>
  );
}

/** VAY-2650: the guest panel: who the guest is, their stay or inquiry, and the team note. */
function ConversationContext({
  thread,
  today,
  data,
}: {
  thread: InboxThread;
  today: string;
  data: GuestPanelData | null;
}) {
  const { t, locale } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const context = thread.conversationContext;
  const name = inboxGuestName(thread);
  const stayStatus = inboxStayStatus(context, today);
  // A booking still waiting (a request, a payment) says so, not what its dates say.
  const waitingStatusKey =
    context.state === "linked" ? (PANEL_WAITING_STATUS_KEYS[context.stay.status] ?? null) : null;
  const copyReference = (reference: string) => {
    void navigator.clipboard
      ?.writeText(reference)
      .then(() => {
        setCopied(true);
        window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopied(false));
  };
  const card = "mt-4 rounded-xl border border-gray-200 p-3";
  const cardTitle =
    "flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-wider text-gray-400";
  const row = (label: string, value: ReactNode) => (
    <>
      <dt className="text-gray-400">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 text-gray-800">{value}</dd>
    </>
  );
  const reference = (value: string, booking: boolean) => (
    <div className="mt-3 flex items-center gap-1.5 rounded-md border border-gray-200 bg-gray-50 py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-gray-800">{value}</code>
      <button
        type="button"
        onClick={() => copyReference(value)}
        aria-label={t(booking ? "inbox.copyBookingNumber" : "inbox.copyReference")}
        title={t(booking ? "inbox.copyBookingNumber" : "inbox.copyReference")}
        className="flex h-8 w-8 items-center justify-center rounded text-gray-500 hover:bg-gray-200 hover:text-gray-800"
      >
        {copied ? (
          <CheckIcon className="h-4 w-4 text-emerald-700" aria-hidden="true" />
        ) : (
          <DocumentDuplicateIcon className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? t(booking ? "inbox.bookingNumberCopied" : "inbox.referenceCopied") : ""}
      </span>
    </div>
  );
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-4">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-bold text-gray-600"
        >
          {initials(name)}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-gray-950">{name}</p>
          {thread.guest.email && (
            <p className="truncate text-xs text-gray-500" title={thread.guest.email}>
              {thread.guest.email}
            </p>
          )}
          {thread.guest.phone && <p className="text-xs text-gray-500">{thread.guest.phone}</p>}
          {!thread.guest.email && !thread.guest.phone && (
            <p className="text-xs text-gray-400">{t("inbox.contactDetailsUnavailable")}</p>
          )}
        </div>
      </div>

      {context.state === "linked" ? (
        <section className={card} aria-label={t("inbox.stay")}>
          <div className={cardTitle}>
            <span>{t("inbox.stay")}</span>
            {waitingStatusKey ? (
              <span className="normal-case tracking-normal">
                <Chip tone="warn">{t(waitingStatusKey)}</Chip>
              </span>
            ) : (
              stayStatus && (
                <span className="normal-case tracking-normal">
                  <Chip tone={STAY_STATUS[stayStatus].tone}>
                    {t(STAY_STATUS[stayStatus].labelKey)}
                  </Chip>
                </span>
              )
            )}
          </div>
          <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-gray-900">
            {formatInboxCalendarDay(context.stay.checkIn, locale)}
            <span className="text-gray-400" aria-hidden="true">
              →
            </span>
            {formatInboxCalendarDay(context.stay.checkOut, locale)}
          </p>
          <p className="mt-0.5 text-[11.5px] text-gray-500">
            {t(context.stay.nights === 1 ? "inbox.nightCountSingle" : "inbox.nightCountPlural", {
              count: context.stay.nights,
            })}
          </p>
          <dl className="mt-2.5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
            {row(
              t("inbox.room"),
              <span className="min-w-0 break-words">
                {context.stay.roomName ||
                  t(
                    context.stay.roomCount === 1
                      ? "inbox.roomCountSingle"
                      : "inbox.roomCountPlural",
                    { count: context.stay.roomCount },
                  )}
                {context.stay.roomNumber
                  ? t("inbox.roomNumberSuffix", { roomNumber: context.stay.roomNumber })
                  : ""}
              </span>,
            )}
            {row(t("inbox.guests"), partyLabel(context.stay.adults, context.stay.children, t))}
            {row(
              t("inbox.channel"),
              <>
                <SourceDot thread={thread} />
                {inboxSourceLabel(thread)}
              </>,
            )}
            {data?.booking &&
              row(t("inbox.payment"), <span>{bookingSettlementLabel(data.booking, t)}</span>)}
          </dl>
          {reference(context.reference, true)}
          <Link
            href={`/bookings/${encodeURIComponent(context.bookingId)}`}
            className="mt-2 inline-flex min-h-10 items-center text-xs font-semibold text-primary-600 hover:underline"
          >
            {t("inbox.openBooking")} →
          </Link>
        </section>
      ) : context.state === "inquiry" ? (
        <section className={card} aria-label={t("inbox.stayInquiry")}>
          <div className={cardTitle}>
            <span>{t("inbox.stayInquiry")}</span>
          </div>
          {context.arrivalDate && context.departureDate ? (
            <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-gray-900">
              {formatInboxCalendarDay(context.arrivalDate, locale)}
              <span className="text-gray-400" aria-hidden="true">
                →
              </span>
              {formatInboxCalendarDay(context.departureDate, locale)}
            </p>
          ) : context.arrivalDate || context.departureDate ? (
            <p className="mt-2.5 text-xs text-gray-500">
              {context.arrivalDate || t("inbox.dateNotSupplied")} –{" "}
              {context.departureDate || t("inbox.dateNotSupplied")}
            </p>
          ) : null}
          <dl className="mt-2.5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
            {row(
              t("inbox.guests"),
              context.adults !== null || context.children !== null
                ? partyLabel(context.adults ?? 0, context.children ?? 0, t)
                : t("inbox.partySizeNotSupplied"),
            )}
            {row(
              t("inbox.channel"),
              <>
                <SourceDot thread={thread} />
                {inboxSourceLabel(thread)}
              </>,
            )}
          </dl>
          {reference(context.sourceReference, false)}
          <p className="mt-2 text-xs text-gray-500">{t("inbox.noBookingYet")}</p>
        </section>
      ) : (
        <section className={card}>
          <p className="text-sm font-semibold text-gray-900">{t("inbox.unlinkedConversation")}</p>
          <p className="mt-1 text-xs leading-5 text-gray-500">{t("inbox.noReservationMatch")}</p>
          {context.sourceReference && (
            <p className="mt-2 font-mono text-xs text-gray-500">{context.sourceReference}</p>
          )}
        </section>
      )}

      {/* Pick H1: the guest's staff note from check-in, the same note, so it is never in two places. */}
      {context.state === "linked" && data && data.checkInNote !== null && (
        <section className={card} aria-label={t("inbox.teamNote")}>
          <div className={cardTitle}>
            <span>{t("inbox.teamNote")}</span>
            <span className="font-medium normal-case tracking-normal">{t("inbox.staffOnly")}</span>
          </div>
          <p
            className={cn(
              "mt-2 whitespace-pre-wrap break-words text-[13px]",
              data.checkInNote ? "text-gray-800" : "text-gray-400",
            )}
          >
            {data.checkInNote || t("inbox.noTeamNote")}
          </p>
          <p className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
            {t("inbox.teamNoteFromCheckIn")}
            {/* Check-in opens for a confirmed booking only, as on the booking page. */}
            {context.stay.status === "confirmed" && (
              <Link
                href={`/check-in/${encodeURIComponent(context.bookingId)}`}
                className="inline-flex min-h-11 items-center font-semibold text-primary-600 hover:underline md:min-h-6"
              >
                {t("inbox.editAtCheckIn")}
              </Link>
            )}
          </p>
        </section>
      )}
    </div>
  );
}

function QuickReplyManager({
  propertyId,
  items,
  onItems,
  onAccessDenied,
  onClose,
}: {
  propertyId: string;
  items: InboxQuickReply[];
  onItems: (items: InboxQuickReply[]) => void;
  onAccessDenied: (error: ReturnType<typeof inboxError>) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<InboxQuickReply | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [variables, setVariables] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function edit(item?: InboxQuickReply) {
    setEditing(item ?? null);
    setName(item?.name ?? "");
    setText(item?.text ?? "");
    setVariables(item?.approvedVariables.join(", ") ?? "");
    setError(null);
  }
  async function handleFailure(parsed: ReturnType<typeof inboxError>) {
    if (await onAccessDenied(parsed)) return;
    if (parsed.code !== "quick_reply_version_conflict") {
      setError(parsed.message);
      return;
    }
    try {
      const latest = await messagingService.getQuickReplies(propertyId);
      onItems(latest.items);
      if (editing) {
        const current = latest.items.find((item) => item.id === editing.id) ?? null;
        setEditing(current);
      }
      setError(t("inbox.errorQuickReplyChanged"));
    } catch (cause) {
      const refreshError = inboxError(cause);
      if (!(await onAccessDenied(refreshError))) setError(refreshError.message);
    }
  }
  async function save() {
    if (!name.trim() || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const response = editing
        ? await messagingService.updateQuickReply(propertyId, {
            ...editing,
            name: name.trim(),
            text: text.trim(),
            approvedVariables: parseVariables(variables),
          })
        : await messagingService.createQuickReply(propertyId, {
            name: name.trim(),
            text: text.trim(),
            approvedVariables: parseVariables(variables),
          });
      onItems(
        editing
          ? items.map((item) => (item.id === response.quickReply.id ? response.quickReply : item))
          : [...items, response.quickReply],
      );
      edit();
    } catch (cause) {
      const parsed = inboxError(cause);
      await handleFailure(parsed);
    } finally {
      setBusy(false);
    }
  }
  async function archive(item: InboxQuickReply) {
    setBusy(true);
    setError(null);
    try {
      await messagingService.archiveQuickReply(propertyId, item);
      onItems(items.filter((candidate) => candidate.id !== item.id));
      if (editing?.id === item.id) edit();
    } catch (cause) {
      const parsed = inboxError(cause);
      await handleFailure(parsed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      onClose={onClose}
      maxWidth="lg"
      ariaLabel={t("inbox.manageQuickReplies")}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700"
          >
            {t("common.close")}
          </button>
          <button
            type="button"
            disabled={!name.trim() || !text.trim() || busy}
            onClick={() => void save()}
            className="rounded-md bg-primary-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy
              ? t("inbox.saving")
              : editing
                ? t("inbox.saveChanges")
                : t("inbox.createQuickReply")}
          </button>
        </div>
      }
    >
      <h2 className="text-lg font-bold text-gray-950">{t("inbox.quickReplies")}</h2>
      <p className="mt-1 text-sm text-gray-500">{t("inbox.quickRepliesDescription")}</p>
      <div className="mt-5 grid gap-5 sm:grid-cols-[180px_1fr]">
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => edit()}
            className={cn(
              "min-h-11 w-full rounded-md px-3 text-left text-sm font-semibold",
              !editing ? "bg-blue-50 text-primary-600" : "text-gray-700 hover:bg-gray-50",
            )}
          >
            {t("inbox.newQuickReply")}
          </button>
          {items.map((item) => (
            <div key={item.id} className="group flex items-center">
              <button
                type="button"
                onClick={() => edit(item)}
                className={cn(
                  "min-h-11 min-w-0 flex-1 truncate rounded-md px-3 text-left text-sm",
                  editing?.id === item.id
                    ? "bg-blue-50 font-semibold text-primary-600"
                    : "text-gray-700 hover:bg-gray-50",
                )}
              >
                {item.name}
              </button>
              <button
                type="button"
                aria-label={t("inbox.archiveQuickReply", { name: item.name })}
                disabled={busy}
                onClick={() => void archive(item)}
                className="p-2 text-gray-400 hover:text-rose-600"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-700">
            {t("inbox.name")}
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-base outline-none focus:border-primary-600 sm:text-sm"
            />
          </label>
          <label className="mt-4 block text-xs font-semibold text-gray-700">
            {t("inbox.replyText")}
            <textarea
              rows={8}
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-base leading-6 outline-none focus:border-primary-600 sm:text-sm"
            />
          </label>
          <label className="mt-4 block text-xs font-semibold text-gray-700">
            {t("inbox.approvedVariables")}
            <input
              value={variables}
              onChange={(event) => setVariables(event.target.value)}
              placeholder={t("inbox.approvedVariablesPlaceholder")}
              className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-base outline-none focus:border-primary-600 sm:text-sm"
            />
          </label>
          <p className="mt-2 text-xs text-gray-500">{t("inbox.quickReplyPreviewExplanation")}</p>
          {error && (
            <p role="alert" className="mt-3 text-xs text-rose-700">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

function FollowUpDialog({
  value,
  timezone,
  busy,
  error,
  onChange,
  onClose,
  onSubmit,
}: {
  value: string;
  timezone: string;
  busy: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const followUpInstant = propertyLocalDateTimeToIso(value, timezone);
  return (
    <Modal
      onClose={onClose}
      ariaLabel={t("inbox.scheduleFollowUp")}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !followUpInstant || new Date(followUpInstant).getTime() <= Date.now()}
            onClick={onSubmit}
            className="rounded-md bg-gray-950 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? t("inbox.scheduling") : t("inbox.scheduleFollowUp")}
          </button>
        </div>
      }
    >
      <h2 className="text-lg font-bold text-gray-950">{t("inbox.followUpLater")}</h2>
      <p className="mt-1 text-sm text-gray-500">
        {t("inbox.followUpExplanation", { timezone: formatTimezoneLabel(timezone) })}
      </p>
      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={() => onChange(defaultFollowUpTime(timezone))}
          className="min-h-11 rounded-md border border-gray-200 px-3 text-sm font-semibold text-gray-700"
        >
          {t("inbox.tomorrow")}
        </button>
        <button
          type="button"
          onClick={() => onChange(defaultFollowUpTime(timezone, 2))}
          className="min-h-11 rounded-md border border-gray-200 px-3 text-sm font-semibold text-gray-700"
        >
          {t("inbox.inTwoDays")}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-4 text-sm text-rose-700">
          {error}
        </p>
      )}
      <label className="mt-4 block text-xs font-semibold text-gray-700">
        {t("inbox.dateAndTime")}
        <input
          type="datetime-local"
          value={value}
          min={formatPropertyDateTimeInput(new Date(), timezone) ?? localDateTimeInput(new Date())}
          onChange={(event) => onChange(event.target.value)}
          className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2.5 text-base outline-none focus:border-primary-600 sm:text-sm"
        />
      </label>
    </Modal>
  );
}

function DirectThreadDialog({
  bookings,
  value,
  loading,
  error,
  onChange,
  onClose,
  onSubmit,
}: {
  bookings: InboxDirectBooking[];
  value: string;
  loading: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      onClose={() => {
        if (!loading) onClose();
      }}
      ariaLabel={t("inbox.newDirectGuestMessage")}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="rounded-md border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!value || loading}
            onClick={onSubmit}
            className="rounded-md bg-primary-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {loading ? t("inbox.opening") : t("inbox.openConversation")}
          </button>
        </div>
      }
    >
      <h2 className="text-lg font-bold text-gray-950">{t("inbox.newMessage")}</h2>
      <p className="mt-1 text-sm leading-6 text-gray-500">{t("inbox.directBookingExplanation")}</p>
      {error && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
        >
          {error}
        </p>
      )}
      {loading && !bookings.length ? (
        <p role="status" className="mt-5 text-sm text-gray-500">
          {t("inbox.loadingDirectBookings")}
        </p>
      ) : bookings.length ? (
        <label className="mt-5 block text-xs font-semibold text-gray-700">
          {t("inbox.directBooking")}
          <select
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2.5 text-base outline-none focus:border-primary-600 sm:text-sm"
          >
            <option value="">{t("inbox.selectBooking")}</option>
            {bookings.map((booking) => (
              <option key={booking.guestBookingId} value={booking.guestBookingId}>
                {booking.primaryGuest.displayName} · {booking.bookingReference} ·{" "}
                {booking.stay.checkIn}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="mt-5 rounded-md border border-gray-200 bg-gray-50 px-3 py-3 text-sm text-gray-600">
          {t("inbox.noEligibleDirectBookings")}
        </p>
      )}
    </Modal>
  );
}

function InboxDenied({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-[calc(100dvh-3rem)] items-center justify-center bg-gray-50 px-4">
      <div className="max-w-md text-center">
        <LockClosedIcon className="mx-auto h-9 w-9 text-gray-400" />
        <h1 className="mt-4 text-lg font-bold text-gray-950">{t("inbox.accessUnavailable")}</h1>
        <p className="mt-2 text-sm leading-6 text-gray-600">
          {t("inbox.accessUnavailableExplanation")}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 min-h-11 rounded-md bg-gray-950 px-4 text-sm font-semibold text-white"
        >
          {t("inbox.tryAgain")}
        </button>
      </div>
    </div>
  );
}

function NoSelection() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <div>
        <EnvelopeIcon className="mx-auto h-9 w-9 text-gray-300" />
        <h2 className="mt-4 text-sm font-semibold text-gray-800">
          {t("inbox.selectConversation")}
        </h2>
        <p className="mt-1 max-w-xs text-xs leading-5 text-gray-500">
          {t("inbox.selectConversationExplanation")}
        </p>
      </div>
    </div>
  );
}
function QueueSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-label={t("inbox.loadingConversations")}
      className="animate-pulse divide-y divide-gray-100"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="h-[108px] px-4 py-4">
          <div className="h-3 w-2/3 rounded bg-gray-200" />
          <div className="mt-3 h-2.5 w-1/2 rounded bg-gray-100" />
          <div className="mt-3 h-2.5 w-full rounded bg-gray-100" />
        </div>
      ))}
    </div>
  );
}
function ConversationSkeleton() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-label={t("inbox.loadingConversation")} className="h-full animate-pulse">
      <div className="h-24 border-b border-gray-200 bg-white p-4">
        <div className="h-4 w-36 rounded bg-gray-200" />
        <div className="mt-3 h-3 w-56 rounded bg-gray-100" />
      </div>
      <div className="space-y-4 p-5">
        <div className="h-24 w-3/5 rounded-xl bg-gray-100" />
        <div className="ml-auto h-20 w-2/3 rounded-xl bg-primary-50" />
        <div className="h-28 w-1/2 rounded-xl bg-gray-100" />
      </div>
    </div>
  );
}
function EmptyQueue({ state }: { state: InboxAttentionState }) {
  const { t } = useTranslation();
  const copy =
    state === "needs_attention"
      ? [t("inbox.emptyCaughtUpTitle"), t("inbox.emptyCaughtUpDescription")]
      : state === "follow_up"
        ? [t("inbox.emptyFollowUpTitle"), t("inbox.emptyFollowUpDescription")]
        : [t("inbox.emptyDoneTitle"), t("inbox.emptyDoneDescription")];
  return (
    <div className="px-6 py-16 text-center">
      <CheckCircleIcon className="mx-auto h-8 w-8 text-gray-300" />
      <h2 className="mt-3 text-sm font-semibold text-gray-800">{copy[0]}</h2>
      <p className="mt-1 text-xs leading-5 text-gray-500">{copy[1]}</p>
    </div>
  );
}
function PaneError({
  error,
  onRetry,
}: {
  error: ReturnType<typeof inboxError>;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="m-4 rounded-lg border border-rose-200 bg-rose-50 p-4" role="alert">
      <p className="text-sm font-semibold text-rose-900">{t("inbox.loadError")}</p>
      <p className="mt-1 text-xs leading-5 text-rose-700">
        {error.message}
        {error.requestId ? t("inbox.requestId", { requestId: error.requestId }) : ""}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 min-h-11 rounded-md border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-800"
      >
        {t("inbox.retry")}
      </button>
    </div>
  );
}

function DeliveryLabel({
  delivery,
  onCopy,
}: {
  delivery: NonNullable<InboxMessage["delivery"]>;
  onCopy?: () => void;
}) {
  const { t } = useTranslation();
  const label =
    delivery.state === "retrying"
      ? t("inbox.deliveryRetrying")
      : delivery.state === "held"
        ? t("inbox.deliveryHeld")
        : t(`inbox.delivery${delivery.state.charAt(0).toUpperCase()}${delivery.state.slice(1)}`);
  const tone =
    delivery.state === "sent"
      ? "text-emerald-700"
      : delivery.state === "queued"
        ? "text-gray-500"
        : delivery.state === "retrying"
          ? "text-amber-700"
          : "text-rose-700";
  return (
    <div
      aria-live="polite"
      className={cn("mt-1 flex items-center gap-2 px-1 text-[10px] font-semibold", tone)}
    >
      <span>{label}</span>
      {delivery.reasonCode && <span>· {deliveryReasonLabel(delivery.reasonCode, t)}</span>}
      {delivery.providerAcknowledgedAt && <span>· {t("inbox.providerAcknowledged")}</span>}
      {delivery.state === "failed" && onCopy && (
        <button type="button" onClick={onCopy} className="underline">
          {t("inbox.copyToNewReply")}
        </button>
      )}
    </div>
  );
}
function AssistedBlock({
  label,
  response,
  stale,
  onDismiss,
  compact = false,
}: {
  label: string;
  response: InboxAssistanceResponse;
  stale: boolean;
  onDismiss: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "mb-4 rounded-md border border-violet-200 bg-violet-50 p-3 text-sm text-violet-950",
        compact && "mt-2 mb-0",
      )}
    >
      <div className="flex items-start gap-2">
        <SparklesIcon className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold text-violet-700">
            {stale ? t("inbox.assistedResultStale") : label}
          </p>
          <p className="mt-1 whitespace-pre-wrap leading-6">{response.assistedText}</p>
          {response.basedThroughMessageId && (
            <p className="mt-2 text-[10px] text-violet-600">
              {t("inbox.basedThroughMessage", {
                messageId: response.basedThroughMessageId.slice(0, 8),
              })}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("inbox.dismissAssistedResult", { label })}
          className="text-violet-500"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
function ActionButton({
  label,
  busy,
  onClick,
  icon,
}: {
  label: string;
  busy: boolean;
  onClick: () => void;
  icon?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50 md:min-h-9"
    >
      {icon}
      {busy ? t("inbox.saving") : label}
    </button>
  );
}
function SourceDot({ thread }: { thread: Pick<InboxThread, "channel" | "providerChannel"> }) {
  const badge = inboxSourceBadge(thread);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[8px] font-bold text-white",
        badge.className,
      )}
    >
      {badge.letter}
    </span>
  );
}

function filterClass(active: boolean) {
  return cn(
    "flex min-h-10 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-sm font-medium md:min-h-9",
    active
      ? "border-primary-600 bg-primary-50 text-primary-700"
      : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50",
  );
}
function heldRouteRecoveryPath(
  reason: Extract<InboxThread["replyRoute"], { state: "held" }>["reasonCode"],
): string | null {
  if (reason === "channel_connection_inactive") return "/channel-manager";
  if (reason === "approved_sender_unavailable" || reason === "email_policy_disallowed") {
    return "/settings";
  }
  return null;
}
/** True from 1280px, where the guest panel sits beside the conversation (VAY-2650). */
function usePanelBeside() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(PANEL_BESIDE);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(PANEL_BESIDE).matches,
    () => false,
  );
}
const PANEL_BESIDE = "(min-width: 1280px)";

/** Focus moves into the open popover and back when it closes: to its button, or to the element
 * `returnTo` names at that moment (the reply box, when "/" opened the templates). */
function usePopoverFocus(open: boolean, returnTo?: () => HTMLElement | null) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const timer = window.setTimeout(() => focusableElements(panelRef.current)[0]?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      (returnTo?.() ?? trigger)?.focus();
    };
  }, [open, returnTo]);
  return { triggerRef, panelRef };
}
function trapFocus(
  event: KeyboardEvent<HTMLElement>,
  panel: HTMLElement | null,
  onClose: () => void,
) {
  if (event.key === "Escape") {
    onClose();
    return;
  }
  if (event.key !== "Tab") return;
  const nodes = focusableElements(panel);
  if (!nodes.length) {
    event.preventDefault();
    return;
  }
  const first = nodes[0]!;
  const last = nodes.at(-1)!;
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
function focusableElements(panel: HTMLElement | null): HTMLElement[] {
  return Array.from(
    panel?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? [],
  ).filter((element) => element.getClientRects().length > 0);
}
function parseAttentionState(value: string | null): InboxAttentionState {
  return value === "follow_up" || value === "done" ? value : "needs_attention";
}
function uniqueThreads(items: InboxThread[]): InboxThread[] {
  return Array.from(new Map(items.map((item) => [item.id, item])).values());
}
function mergeTimeline(
  current: InboxTimelineItem[],
  fresh: InboxTimelineItem[],
): InboxTimelineItem[] {
  const key = (item: InboxTimelineItem) =>
    `${item.kind}:${item.kind === "message" ? item.message.id : item.note.id}`;
  const merged = new Map(current.map((item) => [key(item), item]));
  for (const item of fresh) merged.set(key(item), item);
  return Array.from(merged.values()).sort((left, right) => {
    const leftAt = left.kind === "message" ? left.message.occurredAt : left.note.occurredAt;
    const rightAt = right.kind === "message" ? right.message.occurredAt : right.note.occurredAt;
    return leftAt.localeCompare(rightAt) || key(left).localeCompare(key(right));
  });
}
function parseVariables(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(",")
        .map((variable) => variable.trim())
        .filter(Boolean),
    ),
  );
}
function deliveryReasonLabel(reason: string, t: ReturnType<typeof useTranslation>["t"]): string {
  switch (reason) {
    case "transient_provider_failure":
      return t("inbox.deliveryReasonTemporaryProviderFailure");
    case "ambiguous_provider_outcome":
      return t("inbox.deliveryReasonUnknownProviderOutcome");
    case "access_unavailable":
      return t("inbox.deliveryReasonProviderAccessUnavailable");
    case "provider_configuration_unavailable":
      return t("inbox.deliveryReasonProviderConfigurationUnavailable");
    case "invalid_delivery_payload":
      return t("inbox.deliveryReasonInvalidPayload");
    case "provider_rejected":
      return t("inbox.deliveryReasonProviderRejected");
    case "ota_replies_disabled":
      return t("inbox.deliveryReasonOtaRepliesDisabled");
    case "retry_exhausted":
      return t("inbox.deliveryReasonRetriesExhausted");
    default:
      return humanizeCode(reason);
  }
}
function humanizeCode(value: string): string {
  return value.replaceAll("_", " ").replace(/^./, (character) => character.toUpperCase());
}
function partyLabel(
  adults: number,
  children: number,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  const adultLabel = t(adults === 1 ? "inbox.adultCountSingle" : "inbox.adultCountPlural", {
    count: adults,
  });
  return children
    ? t("inbox.partyCounts", {
        adults: adultLabel,
        children: t(children === 1 ? "inbox.childCountSingle" : "inbox.childCountPlural", {
          count: children,
        }),
      })
    : adultLabel;
}
function isReadAccessDenial(error: ReturnType<typeof inboxError>): boolean {
  return (
    error.status === 403 &&
    [
      "missing_entitlement",
      "inactive_entitlement",
      "missing_resource_access",
      "missing_permission",
    ].includes(error.code ?? "")
  );
}
function isEntitlementOrResourceDenial(error: ReturnType<typeof inboxError>): boolean {
  return (
    error.status === 403 &&
    ["missing_entitlement", "inactive_entitlement", "missing_resource_access"].includes(
      error.code ?? "",
    )
  );
}
function isReplyPermissionDenial(error: ReturnType<typeof inboxError>): boolean {
  return error.status === 403 && error.code === "missing_permission";
}
function localDateTimeInput(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
function relativeLocalInput(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return localDateTimeInput(date);
}
function defaultFollowUpTime(timeZone: string, days = 1): string {
  const today = formatPropertyDateTimeInput(new Date(), timeZone)?.slice(0, 10);
  if (!today) return relativeLocalInput(1);
  const tomorrow = new Date(`${today}T09:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + days);
  return tomorrow.toISOString().slice(0, 16);
}
function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** "Ada Lovelace" → "AL": the avatar in a list row and on Assign. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words.at(-1)!] : words.slice(0, 1);
  return letters.map((word) => Array.from(word)[0]!.toUpperCase()).join("") || "?";
}

/** The person is typing: E types an "e" there, it doesn't mark the conversation done. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    !!target.closest("[contenteditable='true']")
  );
}

/**
 * VAY-2650: the Snooze menu, in the property's time: later today at 18:00 (until 17:00), tomorrow
 * at 09:00, and next Monday at 09:00.
 */
function snoozeChoices(timeZone: string, language: string, now = new Date()): SnoozeOption[] {
  const local = formatPropertyDateTimeInput(now, timeZone);
  if (!local) return [];
  const today = local.slice(0, 10);
  const tomorrow = nextDay(today);
  // Next week: the coming Monday, and on a Sunday the one after (tomorrow is already a Monday).
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  let monday = today;
  for (let day = 0; day < (weekday === 0 ? 8 : 8 - weekday); day += 1) monday = nextDay(monday);
  const choices = [
    ...(local.slice(11) < "17:00"
      ? [{ labelKey: "inbox.snoozeLaterToday", value: `${today}T18:00` }]
      : []),
    { labelKey: "inbox.snoozeTomorrow", value: `${tomorrow}T09:00` },
    { labelKey: "inbox.snoozeNextWeek", value: `${monday}T09:00` },
  ];
  const format = new Intl.DateTimeFormat(inboxDateLocale(language), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
  return choices.flatMap((choice) => {
    const instant = propertyLocalDateTimeToIso(choice.value, timeZone);
    return instant ? [{ ...choice, when: format.format(new Date(instant)) }] : [];
  });
}
