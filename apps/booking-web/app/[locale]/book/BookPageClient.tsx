"use client";

import {
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  decodePicks,
  encodePick,
  evenSplit,
  pickIdentity,
  readPickDraft,
  releaseSoldOutPicks,
  roomGuestProblem,
  roomGuests,
  savePickDraft,
  saveRoomUndo,
  splitParty,
} from "@/lib/roomPicker";
import Toast, { type ToastMessage } from "@/components/booking/Toast";
import RoomGuestsStep from "@/components/booking/RoomGuestsStep";
import { useRouter } from "@/i18n/navigation";
import BookShell from "./BookShell";
import ExtrasStep from "@/components/booking/ExtrasStep";
import {
  extraAmountMinor,
  extraDates,
  extraLinesMinor,
  extraNeedsDay,
  formatExtraDay,
  quoteExtrasMinor,
} from "@/lib/extrasChoices";
import PaymentStep from "@/components/booking/PaymentStep";
import StaySummary, {
  stayButton,
  type SummaryExtra,
  type SummaryRoom,
  type SummaryPerk,
} from "@/components/booking/StaySummary";
import {
  getConciergeOffer,
  takeConciergeOfferToken,
  type ConciergeOffer,
} from "@/services/api/conciergeOffer";
import { formatOfferMoment, offerFitsStay } from "@/lib/conciergeOffer";
import StayBrief from "@/components/booking/StayBrief";
import CancellationPolicy from "@/components/booking/CancellationPolicy";
import GuestDetailsForm, {
  acceptanceGuest,
  emptyGuest,
  guestComplete,
  type GuestDetails,
} from "@/components/booking/GuestDetailsForm";
import { useQuoteGuestDisclosure } from "@/lib/hooks/useQuoteGuestDisclosure";
import { getReplacementAddons, type PricingAddon } from "@/services/api/replacementAddons";
import {
  buildReplacementAddonSelection,
  carryReplacementExtras,
  replacementExtrasScope,
  type ReplacementExtrasValue,
} from "@/services/api/replacementAddonSelection";
import BeforeYouBook, { BookingConsent } from "@/components/booking/BeforeYouBook";
import ReplacementBookingConfirmation, {
  type BookingAttempt,
} from "@/components/booking/ReplacementBookingConfirmation";
import {
  policyBlocks,
  type PricingPaymentMethod,
  type PublicBookingQuote,
  type PublicQuoteGuestDisclosure,
} from "@vayada/domain-booking/replacement-pricing";
import {
  bookingPageMethodsForArrival,
  defaultQuoteMethods,
  getBookingPagePayment,
  noWayToPayReason,
  type BookingPagePayment,
} from "@/services/api/bookingPagePaymentMethods";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useAgencyPage, useHotel, useSlug, useStayPath } from "@/contexts/HotelContext";
import { choiceKeys, choiceText, hotelToday } from "@/lib/roomChoices";
import { hotelCountryName } from "@/lib/checkoutTerms";
import { paymentMethodOptions } from "@/lib/paymentMethodOptions";
import {
  bookEntry,
  bookStepQuery,
  bookSteps,
  parseBookStep,
  reachableStep,
  readBookFlowDraft,
  readStayCarryOver,
  saveStayCarryOver,
  clearStayCarryOver,
  saveBookFlowDraft,
  clearBookFlowDraft,
  type BookStep,
} from "@/lib/bookFlow";
import { useReplacementQuote } from "@/lib/hooks/useReplacementQuote";
import { serverNow } from "@/lib/serverClock";
import { resolveLocale } from "@/lib/utils";
import { bookingService } from "@/services/api/booking";
import { funnelErrorCode, trackEvent } from "@/services/api/tracking";
import BookingNotice from "@/components/booking/BookingNotice";
import {
  saveGuestDetails,
  saveLastBooking,
  toConfirmationBooking,
} from "@/lib/storage/bookingDraft";
import {
  chosenRatesPaymentMethods,
  getReplacementOffers,
  quoteMoneyAmount,
  roomQuoteRequest,
  type PricingRoom,
  type RoomChoice,
} from "@/services/api/replacementOffers";

const button = "rounded-full bg-primary-600 px-5 py-3 font-semibold text-white disabled:opacity-40";
const newRoom = (): RoomChoice => ({
  selectionId: crypto.randomUUID(),
  publicOfferKey: "",
  adults: "",
  childAges: [],
});

export default function BookPageClient() {
  const { slug } = useSlug();
  // The step is read from the URL (VAY-2195).
  return (
    <Suspense fallback={null}>
      <RoomQuoteForm key={slug} slug={slug} />
    </Suspense>
  );
}

function RoomQuoteForm({ slug }: { slug: string }) {
  const t = useTranslations("home");
  const tAddons = useTranslations("addons");
  const tGuestErrors = useTranslations("guestErrors");
  const tBookingErrors = useTranslations("bookingErrors");
  const tCheckout = useTranslations("checkout");
  const tPayment = useTranslations("payment");
  const tDetails = useTranslations("guestDetails");
  const tReview = useTranslations("reviewPay");
  const locale = useLocale();
  const tBefore = useTranslations("beforeYouBook");
  const tGroup = useTranslations("groupRooms");
  const tCommon = useTranslations("common");
  const tExtrasRooms = useTranslations("extrasRooms");
  const { hotel } = useHotel();
  // VAY-2462: this stay's pages, under the stay on an agency's address.
  const stayPath = useStayPath();
  const { agency } = useAgencyPage();
  // VAY-2347: the one tick, for the price, rules and room names it was given for.
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  // The price whose Confirm was pressed before the box was ticked (VAY-2306).
  const [consentMissedFor, setConsentMissedFor] = useState<string | null>(null);
  const consentErrorId = useId();
  // VAY-2416: where Confirm shows, at the bottom of "Your stay".
  const [confirmSlot, setConfirmSlot] = useState<HTMLDivElement | null>(null);
  const [rooms, setRooms] = useState<PricingRoom[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [reload, setReload] = useState(0);
  const [extras, setExtras] = useState<ReplacementExtrasValue | null>(null);
  // VAY-2393: extras chosen for other rooms of this stay, fitted to these rooms once they're known.
  const [carried, setCarried] = useState<ReplacementExtrasValue | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [allocationRevision, setAllocationRevision] = useState(0);
  const [addonCatalogue, setAddonCatalogue] = useState<PricingAddon[] | null>(null);
  const [addonError, setAddonError] = useState(false);
  const [addonReload, setAddonReload] = useState(0);
  // VAY-2391: Continue was pressed while an extra still needs its day; the next change clears it.
  const [extrasTried, setExtrasTried] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setAddonCatalogue(null);
    setAddonError(false);
    void getReplacementAddons(slug, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setAddonCatalogue(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAddonError(true);
      });
    return () => controller.abort();
  }, [slug, addonReload]);
  // VAY-2545: from "Book this offer", the Concierge offer as it is now. A link that isn't (or no
  // longer is) bookable counts for nothing; the booking then goes on as usual.
  const [concierge, setConcierge] = useState<{ token: string; offer: ConciergeOffer } | null>(null);
  useEffect(() => {
    const token = takeConciergeOfferToken(slug);
    if (!token) return;
    const controller = new AbortController();
    void getConciergeOffer(slug, token, controller.signal)
      .then((offer) => {
        if (!controller.signal.aborted && offer?.state === "active") setConcierge({ token, offer });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [slug]);
  const [choices, setChoices] = useState<RoomChoice[]>([]);
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [promoCode, setPromoCode] = useState("");
  // Only for the offer's own stay (another room, rate or dates is a booking like any other): its
  // perk in the price, and its secret with the booking.
  const offerStay =
    concierge &&
    offerFitsStay(concierge.offer, {
      checkIn,
      checkOut,
      offerKeys: choices.map((choice) => choice.publicOfferKey),
    })
      ? concierge
      : null;
  const perk: SummaryPerk | null = offerStay?.offer.perk
    ? {
        ...offerStay.offer.perk,
        untilText: formatOfferMoment(offerStay.offer.perk.until, locale, hotel?.timezone),
      }
    : null;
  const [entry, setEntry] = useState<string | null>(null);
  // Set once the first page decided where a room card's hand-off opens.
  const handedOver = useRef(false);
  const [payment, setPayment] = useState<"" | PricingPaymentMethod>("");
  const [guest, setGuest] = useState<GuestDetails>(emptyGuest);
  // VAY-2320: a group chose its rooms on the hotel page (its own Extras features follow).
  const [fromPicks, setFromPicks] = useState(false);
  // The hotel page's search for this stay: the rooms step's "Change rooms" and Back go there.
  const [homeSearch, setHomeSearch] = useState("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const picks = decodePicks(params.getAll("pick"));
    const adults = Number(params.get("adults"));
    const offer = params.get("offer") ?? "";
    const [stayIn, stayOut] = [params.get("checkIn") ?? "", params.get("checkOut") ?? ""];
    const party = (name: string, min: number) => {
      const value = Number(params.get(name));
      return !!params.get(name) && Number.isInteger(value) && value >= min && value <= 99;
    };
    // The hotel page's search for this stay, with only a party it can read. A group's rooms are
    // chosen again room by room (VAY-2320); a room card's party in one.
    const valid: Record<string, boolean> = {
      adults: party("adults", 1),
      children: party("children", 0),
    };
    const home = new URLSearchParams();
    for (const name of ["checkIn", "checkOut", "adults", "children", "promoCode"])
      if (params.get(name) && valid[name] !== false) home.set(name, params.get(name)!);
    if (picks && params.get("rooms")) home.set("rooms", params.get("rooms")!);
    // VAY-2462: on an agency's address the stay page also keeps the agency's own room count and
    // code, for its way back to all stays.
    if (agency)
      for (const name of ["agencyRooms", "agencyPromo"])
        if (params.get(name)) home.set(name, params.get(name)!);
    // VAY-2446: /book only continues a choice made on the hotel page for a stay, a room card's or
    // a group's. The old room form (which also took the dates) is gone: without one, the guest
    // chooses on the hotel page.
    const choiceMade =
      /^\d{4}-\d{2}-\d{2}$/.test(stayIn) &&
      /^\d{4}-\d{2}-\d{2}$/.test(stayOut) &&
      stayIn < stayOut &&
      (!!picks || (/^pricing-offer\.v2:[a-f0-9]{64}$/.test(offer) && valid.adults));
    if (!choiceMade) {
      router.replace(stayPath(`/?${home}`));
      return;
    }
    // VAY-2195: a refresh or Back keeps what this tab chose for the same hand-off.
    const handOff = bookEntry(window.location.search);
    setEntry(handOff);
    setFromPicks(!!picks);
    setHomeSearch(home.toString());
    // VAY-2393: a room changed or removed on the Extras step keeps this tab's choices.
    const carry = readStayCarryOver(slug, {
      checkIn: params.get("checkIn") ?? "",
      checkOut: params.get("checkOut") ?? "",
    });
    const draft = readBookFlowDraft(slug, handOff);
    if (draft) {
      setCheckIn(draft.checkIn);
      setCheckOut(draft.checkOut);
      setPromoCode(draft.promoCode);
      setChoices(draft.choices);
      setAllocationRevision(draft.allocationRevision);
      setExtras(draft.extras);
      setPayment(draft.payment);
      setGuest(draft.guest);
      // A refresh before the carried extras were fitted to these rooms still fits them.
      if (carry?.extras && !draft.extras) setCarried(carry.extras);
      return;
    }
    setCheckIn(params.get("checkIn") ?? "");
    setCheckOut(params.get("checkOut") ?? "");
    setPromoCode(params.get("promoCode") ?? "");
    if (carry) {
      setCarried(carry.extras);
      setGuest(carry.guest);
      setPayment(carry.payment);
    }
    // A room card hands over its choice and the rooms the party needs (VAY-2190); child ages
    // stay blank until chosen. VAY-2320: a group chose each room on the hotel page: its rate and
    // its guests. VAY-2393: a room keeps its children's ages from before a change while it has
    // as many children.
    if (picks) {
      setChoices(
        picks.map((pick, index) => ({
          ...newRoom(),
          publicOfferKey: pick.publicOfferKey,
          adults: String(pick.adults),
          childAges:
            carry?.childAges[index]?.length === pick.children
              ? carry.childAges[index]!
              : Array(pick.children).fill(""),
        })),
      );
      return;
    }
    const children = Math.trunc(Number(params.get("children")) || 0);
    const childCount = Math.min(Math.max(children, 0), 99 - adults);
    // VAY-2545: a Concierge offer knows the children's ages: one per child, 0 to 17.
    const ages = (params.get("childAges") ?? "").split(",").filter(Boolean);
    const knownAges =
      ages.length === childCount && ages.every((age) => /^(1[0-7]|[0-9])$/.test(age)) ? ages : null;
    const roomCount = Math.min(
      Math.max(Math.trunc(Number(params.get("rooms")) || 1), 1),
      adults,
      9,
    );
    // VAY-2446: adults spread evenly, and the children in the rooms with the fewest adults, as a
    // group's rooms are (the room form that moved them is gone).
    setChoices(
      splitParty(adults, childCount, roomCount).map((room) => ({
        ...newRoom(),
        publicOfferKey: offer,
        adults: String(room.adults),
        // In order, as the rooms take the children.
        childAges: knownAges?.splice(0, room.children) ?? Array(room.children).fill(""),
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pagePayment, setPagePayment] = useState<BookingPagePayment>({
    methods: ["card", "pay_at_property"],
    earliestArrival: {},
    termsText: null,
    extras: {},
    groupExtras: true,
  });
  const [pagePaymentLoaded, setPagePaymentLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void getBookingPagePayment(slug, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setPagePayment(value);
        setPagePaymentLoaded(true);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [slug]);
  // Bank transfer and PayPal need their payment deadline to end before check-in (VAY-2145).
  const paymentMethods = bookingPageMethodsForArrival(pagePayment, checkIn);
  // VAY-2309: once the catalog names them, only the ways every chosen rate takes are offered.
  const rateMethods = rooms && chosenRatesPaymentMethods(rooms, choices);
  const offeredMethods = rateMethods
    ? paymentMethods.filter((method) => rateMethods.includes(method))
    : paymentMethods;
  // No way the hotel offers fits the chosen rates, or (VAY-2348) none of its ways is open for these
  // dates: no price is asked for, and the steps say so.
  const noWayToPay = pagePaymentLoaded && !offeredMethods.length && (!!rateMethods || !!rooms);
  // VAY-2348 (D8): only when nothing on offer can be paid for these dates is online booking
  // unavailable for them; another rate that can is the way out otherwise.
  const noWayReason = noWayToPay
    ? noWayToPayReason(
        pagePayment.methods,
        paymentMethods,
        rateMethods,
        rooms?.flatMap((room) => room.offers.map((offer) => offer.paymentMethods)) ?? [],
      )
    : null;
  const noWayToPayTitle = tPayment(
    noWayReason === "dates"
      ? "noWayToPayTheseDates"
      : noWayReason === "otherRooms"
        ? "noWayToPayOnTheseDates"
        : "noWayToPay",
  );
  useEffect(() => {
    // A restored choice waits for the hotel's own methods before it is judged.
    if (!pagePaymentLoaded) return;
    setPayment((current) => (current && !offeredMethods.includes(current) ? "" : current));
    // offeredMethods is derived from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagePayment, checkIn, pagePaymentLoaded, JSON.stringify(rateMethods)]);
  useEffect(() => {
    const controller = new AbortController();
    setRooms(null);
    setCatalogError(false);
    void getReplacementOffers(slug, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setRooms(value);
        // A choice handed over by a room card that is no longer offered is chosen again.
        const offered = new Set(value.flatMap(({ offers }) => offers.map((o) => o.publicOfferKey)));
        setChoices((current) =>
          current.map((choice) =>
            offered.has(choice.publicOfferKey) ? choice : { ...choice, publicOfferKey: "" },
          ),
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, [slug, reload]);
  // Until the guest picks how to pay, the price uses the first way the hotel offers that the
  // chosen rates take, paying at the hotel first (nothing is charged now); a way the rooms refuse
  // anyway moves on to the next.
  const [fallback, setFallback] = useState(0);
  const defaultMethods = defaultQuoteMethods(paymentMethods, rateMethods);
  // The chosen rates can change the list under a moved-on fallback: it stays on the last way.
  const method =
    payment ||
    (pagePaymentLoaded
      ? (defaultMethods[Math.min(fallback, defaultMethods.length - 1)] ?? "")
      : "");
  // VAY-2200: without promo codes a code from an old link or draft is never sent.
  const promoCodesEnabled = hotel?.promoCodesEnabled !== false;
  const quotedPromoCode = promoCodesEnabled ? promoCode : "";
  const baseRequest =
    rooms && method
      ? roomQuoteRequest(rooms, choices, checkIn, checkOut, method, quotedPromoCode)
      : null;
  const roomsComplete =
    !!rooms && !!roomQuoteRequest(rooms, choices, checkIn, checkOut, "card", quotedPromoCode);
  // VAY-2393: carried extras are fitted to these rooms once they and the catalogue are known.
  const carryTo = baseRequest?.selection ?? null;
  useEffect(() => {
    if (!carried || !carryTo || !addonCatalogue) return;
    setExtras(carryReplacementExtras(carried, addonCatalogue, carryTo, allocationRevision));
    setCarried(null);
    // The selection is rebuilt on every render; it only matters once it exists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carried, !!carryTo, addonCatalogue, allocationRevision]);
  // The carry-over is used up once this hand-off's draft holds it and its extras are fitted. Not
  // on mount: React may mount twice (Strict Mode) and the second one still needs it.
  useEffect(() => {
    if (entry !== null && !carried) clearStayCarryOver(slug);
  }, [entry, carried, slug]);
  const addons = buildReplacementAddonSelection(
    addonCatalogue ?? [],
    baseRequest?.selection ?? null,
    allocationRevision,
    extras,
  );
  const request =
    baseRequest && addons !== null
      ? {
          ...baseRequest,
          selection: {
            ...baseRequest.selection,
            version: "public-pricing-selection.v2" as const,
            addons,
          },
        }
      : null;
  // Extras chosen for another stay or another list of extras (a restored draft, changed dates or
  // extras that can't load) can't be priced: they are cleared, so the step never gets stuck.
  useEffect(() => {
    if (!extras || !baseRequest || (addonCatalogue === null && !addonError)) return;
    if (
      extras.scope !==
      replacementExtrasScope(addonCatalogue ?? [], baseRequest.selection, allocationRevision)
    )
      setExtras(null);
  }, [extras, baseRequest, addonCatalogue, addonError, allocationRevision]);
  const changeChoices = (change: (current: RoomChoice[]) => RoomChoice[]) => {
    setChoices(change);
    setAllocationRevision((value) => value + 1);
    setExtras(null);
    setFallback(0);
  };
  // A room that breaks its limits (VAY-2320) is fixed on the rooms step before pricing.
  const roomOf = (choice: RoomChoice) =>
    rooms?.find((room) => room.offers.some((o) => o.publicOfferKey === choice.publicOfferKey));
  const guestProblems =
    !!rooms && choices.some((choice) => !!roomGuestProblem(roomOf(choice), choice));
  const { quote, error, errorStatus, errorCode, loading, submit } = useReplacementQuote(
    slug,
    noWayToPay || guestProblems ? null : request,
  );
  // VAY-2164: why the price was refused or ran out, in the page's language.
  const errorTitle = error ? tBookingErrors(`quote.${error}`) : "";
  const { displayExact, converts, chargedPrice } = useCurrency();
  // VAY-2588: checkout's amounts in the guest's currency only, exactly ("US$346.50"); the
  // summary's last line names the charged amount once.
  const money = (minor: string, currency: string) =>
    displayExact(quoteMoneyAmount(minor, currency), currency);
  // Cancellation fees are what the hotel charges, so they show in its currency (Flamur, 2026-11-23).
  const chargedMoney = (minor: string, currency: string) =>
    chargedPrice(quoteMoneyAmount(minor, currency), currency);
  const chargedFor = (price?: PublicBookingQuote) =>
    price && converts(price.currency)
      ? {
          currency:
            new Intl.DisplayNames([resolveLocale(locale)], { type: "currency" }).of(
              price.currency,
            ) ?? price.currency,
          amount: chargedPrice(quoteMoneyAmount(price.totalMinor, price.currency), price.currency),
          shown: money(price.totalMinor, price.currency),
        }
      : null;
  // An updated price for the same choices that differs from the one the guest saw says so.
  const requestIdentity = JSON.stringify(request);
  const shownQuote = useRef<{
    identity: string;
    quoteId: string;
    total: string;
    currency: string;
  } | null>(null);
  const [priceChange, setPriceChange] = useState<string | null>(null);
  // The last price for these choices: when an updated price is refused, the summary keeps it as
  // expired instead of disappearing.
  const [seenQuote, setSeenQuote] = useState<{ identity: string; quote: PublicBookingQuote }>();
  useEffect(() => {
    if (!quote) return;
    setSeenQuote({ identity: requestIdentity, quote });
    const before = shownQuote.current;
    if (before && before.quoteId !== quote.quoteId)
      setPriceChange(
        before.identity === requestIdentity && before.total !== quote.totalMinor
          ? money(before.total, before.currency)
          : null,
      );
    shownQuote.current = {
      identity: requestIdentity,
      quoteId: quote.quoteId,
      total: quote.totalMinor,
      currency: quote.currency,
    };
    // A new quote is the only change that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.quoteId]);

  // VAY-2195: the booking steps, `step` in the URL. A step only opens once the steps before it
  // are complete; until the catalogues are in, a later step waits.
  const router = useRouter();
  const wanted = parseBookStep(useSearchParams().get("step"));
  const extrasOffered =
    addonError ||
    (addonCatalogue ?? []).some(
      (addon) => !baseRequest || addon.currency === baseRequest.selection.currency,
    );
  const steps = bookSteps(extrasOffered);
  // The guest rules of the price on screen; the last ones known keep the details form steady while
  // a new price's rules load (VAY-2163).
  const guestRulesQuote = useQuoteGuestDisclosure(
    slug,
    wanted === "details" || wanted === "payment" ? quote : undefined,
  );
  const [knownRules, setKnownRules] = useState<PublicQuoteGuestDisclosure["choices"] | null>(null);
  useEffect(() => {
    if (guestRulesQuote.disclosure) setKnownRules(guestRulesQuote.disclosure.choices);
  }, [guestRulesQuote.disclosure]);
  const detailsComplete = guestComplete(guest, knownRules);
  // This price's own guest rules; booking sends the details under them, and until they are
  // known the phone is required (VAY-2163).
  const quoteRules =
    guestRulesQuote.disclosure && guestRulesQuote.disclosure.quoteId === quote?.quoteId
      ? guestRulesQuote.disclosure
      : null;
  const rulesForQuote = quoteRules?.choices ?? null;
  // While the rules load (after a refresh), a blank phone doesn't send the guest back a step;
  // booking itself still waits for this price's rules.
  const detailsReady =
    detailsComplete ||
    (!knownRules &&
      guestComplete(guest, { phoneRequired: false } as PublicQuoteGuestDisclosure["choices"]));
  // A booking attempt whose outcome isn't known yet: the guest stays on the payment step with the
  // same price, way to pay and details until it is settled, so a retry can't book twice.
  const [attempt, setAttempt] = useState<BookingAttempt | null>(null);
  const attemptOpen = !!attempt;
  const settled =
    entry !== null &&
    pagePaymentLoaded &&
    (rooms !== null || catalogError) &&
    (addonCatalogue !== null || addonError);
  const step = settled
    ? reachableStep(wanted, steps, {
        // A group's room that breaks its limits keeps it on the rooms step (VAY-2320).
        rooms: roomsComplete && !guestProblems,
        extras: addons !== null,
        details: detailsReady,
      })
    : wanted;
  // VAY-2393: a removed room's Undo belongs to the Extras step it was removed on.
  useEffect(() => setToast(null), [step]);
  // The steps this tab moved forward from, so in-page Back returns through the browser history.
  const forwardFrom = useRef<BookStep[]>([]);
  const go = (next: BookStep, replace = false) => {
    // VAY-2464: a Back pressed while /book loads leaves it before its steps settle. The address is
    // then the hotel page's, and a step change built from it would send the guest forward again,
    // without their rooms.
    if (!window.location.pathname.endsWith("/book")) return;
    const href = stayPath(`/book?${bookStepQuery(window.location.search, next)}`);
    if (replace) return router.replace(href);
    if (steps.indexOf(next) > steps.indexOf(step)) forwardFrom.current.push(step);
    router.push(href);
  };
  const goBack = (target: BookStep) => {
    const from = forwardFrom.current;
    if (from[from.length - 1] !== target) return go(target);
    from.pop();
    router.back();
  };
  useEffect(() => {
    // The browser's own Back lands on a step this tab moved forward from.
    const from = forwardFrom.current;
    while (from.length && from[from.length - 1] === step) from.pop();
  }, [step]);
  const next = steps[steps.indexOf(step) + 1] ?? "payment";
  const previous = steps[steps.indexOf(step) - 1] ?? "rooms";
  useEffect(() => {
    if (attemptOpen && wanted !== "payment") go("payment", true);
    else if (settled && step !== wanted) go(step, true);
    // go reads the current URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, step, wanted, attemptOpen]);
  // Another price or step starts without the mark of an earlier press.
  useEffect(() => setConsentMissedFor(null), [quote?.quoteId, step]);
  // VAY-2197: the funnel counts the Extras stage for every hotel with extras, so a stay without
  // the step still passes it.
  const passMissingExtras = () => {
    if (!steps.includes("extras"))
      trackEvent(slug, "addons_step_passed", { extrasShown: false, extrasChosen: false });
  };
  // The step last reported as shown; a room card's hand-off never shows the rooms.
  const viewed = useRef<BookStep | null>(null);
  // A room card's complete choice opens at the first step after the rooms; so does a group's,
  // once it chose its last room (VAY-2393). Children's ages still to give keep the rooms step.
  useEffect(() => {
    if (!settled || handedOver.current) return;
    handedOver.current = true;
    if (wanted === "rooms" && roomsComplete && !guestProblems) {
      viewed.current = "rooms";
      passMissingExtras();
      go(steps[1] ?? "payment", true);
    }
    // Only the first settled render decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled]);
  // VAY-2446: a choice the hotel no longer offers is made again on the hotel page's room cards
  // (the room form that offered the others is gone). Its draft goes too, or the same hand-off
  // would restore it and come straight back.
  const notOffered = !!rooms?.length && choices.some((choice) => !roomOf(choice));
  useEffect(() => {
    if (!notOffered || attemptOpen) return;
    clearBookFlowDraft(slug);
    router.replace(stayPath(`/?${homeSearch}`));
    // router changes identity on navigation; the choice decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notOffered]);
  // Each step the guest is shown, once per arrival, after the page knows which one it is.
  useEffect(() => {
    if (!settled || viewed.current === step) return;
    viewed.current = step;
    trackEvent(slug, "step_viewed", { step });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, step]);
  useEffect(() => {
    if (entry === null) return;
    saveBookFlowDraft(slug, {
      version: 1,
      entry,
      checkIn,
      checkOut,
      promoCode,
      choices,
      allocationRevision,
      extras,
      payment,
      guest,
    });
  }, [
    slug,
    entry,
    checkIn,
    checkOut,
    promoCode,
    choices,
    allocationRevision,
    extras,
    payment,
    guest,
  ]);
  // The price follows every change; on the rooms step (each room's price, VAY-2320) once the page
  // knows it stays there, so a complete hand-off is priced on the next step. A refused way to
  // pay moves to the next one.
  useEffect(() => {
    if (
      (step === "rooms" && !settled) ||
      !request ||
      noWayToPay ||
      guestProblems ||
      quote ||
      loading ||
      error
    )
      return;
    const timer = setTimeout(submit, 400);
    return () => clearTimeout(timer);
    // submit belongs to this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(request), step, settled, noWayToPay, guestProblems, quote, loading, error]);
  // Only a refusal of this price moves on; a failed request can be tried again.
  const refused = !!errorStatus && errorStatus >= 400 && errorStatus < 500 && errorStatus !== 429;
  useEffect(() => {
    if (!error || !refused || quote) return;
    // VAY-2200: the hotel switched promo codes or extras off meanwhile. Price again without them;
    // the way to pay wasn't the problem.
    if (errorCode === "PROMO_CODES_UNAVAILABLE" || errorCode === "ADDONS_UNAVAILABLE") {
      if (errorCode === "PROMO_CODES_UNAVAILABLE") setPromoCode("");
      else setExtras(null);
      return;
    }
    // VAY-2232: an extra's notice ran out while the page was open. Price without the extras and
    // load them again, so it shows as needing notice.
    if (errorCode === "ADDON_NEEDS_NOTICE") {
      setExtras(null);
      setAddonReload((value) => value + 1);
      return;
    }
    // A way to pay picked on Payment can only change there: before it, a refused one goes back
    // to the hotel's own order, starting with another way to pay.
    if (payment && step !== "payment") {
      setPayment("");
      setFallback(
        Math.max(
          0,
          defaultMethods.findIndex((value) => value !== payment),
        ),
      );
    } else if (!payment && fallback + 1 < defaultMethods.length) setFallback((value) => value + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  // VAY-2197: an error the guest sees, once per price (the rooms step shows them too since
  // VAY-2446); a refusal the steps recover from by themselves (pricing again without promo codes
  // or extras, or another way to pay) isn't one, and neither is one hidden behind an open
  // booking attempt. One that came before the page settled counts once it does.
  useEffect(() => {
    if (!error || !settled || attemptOpen) return;
    const recovers =
      refused &&
      !quote &&
      (errorCode === "PROMO_CODES_UNAVAILABLE" ||
        errorCode === "ADDONS_UNAVAILABLE" ||
        errorCode === "ADDON_NEEDS_NOTICE" ||
        (payment ? step !== "payment" : fallback + 1 < defaultMethods.length));
    if (recovers) return;
    trackEvent(slug, "booking_error", {
      step,
      reason: quote ? "price_expired" : refused ? "price_refused" : "pricing_failed",
      code: funnelErrorCode(errorCode),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, settled]);
  // VAY-2309: no price is asked for when no way to pay fits the chosen rates, so no refusal
  // reports it; the funnel still counts the dead end on each step it shows.
  useEffect(() => {
    if (!noWayToPay || !settled || step === "rooms") return;
    trackEvent(slug, "booking_error", { step, reason: "price_refused" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noWayToPay, settled, step]);
  // Back to the room cards for this stay; a group's other rooms stay chosen there (VAY-2320).
  const backToRooms = () => router.push(stayPath(`/?${homeSearch}`));
  // VAY-2347: deadlines are worded on the hotel's calendar day by the server's clock, never in the
  // guest's device's zone; the price's guest rules name the zone the server books in.
  const hotelZone = guestRulesQuote.disclosure?.propertyTimeZone ?? (hotel?.timezone || "Etc/UTC");
  const hotelNow = new Date(serverNow());
  const hotelDate = hotelToday(hotelZone, hotelNow);
  const hotelCountry = hotelCountryName(hotel?.country, locale);
  // VAY-2347: each offered way to pay with its words and amounts; the price's own way gives the
  // "Your stay" payment lines and the button's words.
  const methodOptions = paymentMethodOptions(
    offeredMethods,
    {
      // A hotel accepts the same way for every price: while re-pricing, the last price (or the
      // hotel's own setting) still says whether the guest asks or books.
      request:
        (quote ?? (seenQuote?.identity === requestIdentity ? seenQuote.quote : undefined))
          ?.acceptanceMode === "request" ||
        (!quote && seenQuote?.identity !== requestIdentity && hotel?.instantBook === false),
      amounts: quote
        ? {
            total: money(quote.totalMinor, quote.currency),
            now: money(quote.dueNowMinor, quote.currency),
            later: money(quote.dueLaterMinor, quote.currency),
            zero: money("0", quote.currency),
          }
        : { total: "", now: "", later: "", zero: "" },
    },
    tReview,
  );
  const pricedOption = methodOptions.find((option) => option.method === quote?.paymentMethod);
  const choiceName = (room: PricingRoom, publicOfferKey: string) => {
    const index = room.offers.findIndex((offer) => offer.publicOfferKey === publicOfferKey);
    return choiceText(
      choiceKeys(room.offers, { checkIn, timezone: hotelZone }, hotelNow)[index]!,
      { checkIn, timezone: hotelZone, formatDate: (date) => date },
      t,
      hotelNow,
    ).name;
  };
  const summaryRooms: SummaryRoom[] = choices.flatMap((choice) => {
    const room = rooms?.find((r) =>
      r.offers.some((o) => o.publicOfferKey === choice.publicOfferKey),
    );
    return room
      ? [
          {
            selectionId: choice.selectionId,
            name: room.name,
            choice: choiceName(room, choice.publicOfferKey),
            image: room.images?.[0]?.url,
            // VAY-2320: who sleeps in each of a group's rooms.
            guests: [
              tCommon("adults", { count: Number(choice.adults) || 0 }),
              ...(choice.childAges.length
                ? [tCommon("children", { count: choice.childAges.length })]
                : []),
            ].join(", "),
          },
        ]
      : [];
  });
  // Each room with its rate, so the policy blocks of two rates of one room tell them apart.
  const roomNames = Object.fromEntries(
    summaryRooms.map((room) => [room.selectionId, `${room.name} · ${room.choice}`]),
  );
  // VAY-2393: the next hand-off for this stay starts with the guest's choices for these rooms.
  const carryStay = (rooms: RoomChoice[]) =>
    saveStayCarryOver(slug, {
      checkIn,
      checkOut,
      childAges: rooms.map((choice) => choice.childAges),
      extras,
      payment,
      guest,
      at: Date.now(),
    });
  const focusStay = () =>
    requestAnimationFrame(() =>
      document.getElementById("stay-summary-title")?.focus({ preventScroll: true }),
    );
  // VAY-2393: Change goes back to the room cards with that room open; its new place comes back
  // to the steps. A room card's single hand-off goes back to the cards as before.
  const changeRoom = (index: number) => {
    if (!fromPicks) return backToRooms();
    carryStay(choices);
    const home = new URLSearchParams(homeSearch);
    home.set("change", String(index + 1));
    router.push(stayPath(`/?${home}`));
  };
  // VAY-2393: Remove spreads the adults evenly over the rooms left; each keeps its children, and
  // the removed room's go where roomGuests puts them. While every place still fits, the guest
  // stays here with the extras carried over; otherwise the room cards open with the place that
  // no longer fits. Undo brings everything back for 6 seconds.
  const removeRoomFromExtras = (index: number, byKeyboard: boolean) => {
    if (!rooms || choices.length < 2) return;
    const before = {
      choices,
      extras,
      allocationRevision,
      search: window.location.search,
      homeSearch,
      entry,
    };
    const adults = choices.reduce((sum, choice) => sum + (Number(choice.adults) || 0), 0);
    const kept = choices.filter((_, position) => position !== index);
    const split = evenSplit(adults, kept.length);
    const moved = choices[index]!.childAges;
    const movedTo = roomGuests(split, moved.length);
    let child = 0;
    const next = kept.map((choice, position) => {
      const count = movedTo[position]!.children;
      const childAges = [...choice.childAges, ...moved.slice(child, child + count)];
      child += count;
      return { ...choice, adults: String(split[position]), childAges };
    });
    // The hotel page's picks follow, so Change and Back show these rooms.
    const identity = pickIdentity({
      checkIn,
      checkOut,
      promoCode: new URLSearchParams(before.search).get("promoCode"),
    });
    const hotelBefore = readPickDraft(slug, identity);
    savePickDraft(slug, identity, {
      split,
      picks: next.map((choice) => ({
        roomTypeId: roomOf(choice)!.roomTypeId,
        publicOfferKey: choice.publicOfferKey,
      })),
      children: next.map((choice) => choice.childAges.length),
    });
    const home = new URLSearchParams(homeSearch);
    home.set("rooms", String(next.length));
    const message =
      next.length === 1
        ? t("roomsProgress.removedToOne", { number: index + 1, adults })
        : t("roomsProgress.removed", { number: index + 1 });
    const tooSmall = next.findIndex((choice) => !!roomGuestProblem(roomOf(choice), choice));
    if (tooSmall !== -1) {
      home.set("change", String(tooSmall + 1));
      carryStay(next);
      saveRoomUndo(slug, {
        message: `${message} ${tExtrasRooms("pickAnother")}`,
        bookSearch: before.search,
        identity,
        hotel: hotelBefore,
        focusAction: byKeyboard,
        at: Date.now(),
      });
      return router.push(stayPath(`/?${home}`));
    }
    const search = new URLSearchParams(before.search);
    search.delete("pick");
    search.set("rooms", String(next.length));
    for (const choice of next)
      search.append(
        "pick",
        encodePick({
          adults: Number(choice.adults),
          children: choice.childAges.length,
          publicOfferKey: choice.publicOfferKey,
        }),
      );
    window.history.replaceState(null, "", `${window.location.pathname}?${search}`);
    setEntry(bookEntry(search.toString()));
    setHomeSearch(home.toString());
    setCarried(before.extras);
    setExtras(null);
    setChoices(next);
    setAllocationRevision((value) => value + 1);
    // The pressed Remove is gone: a pointer's focus goes to the rooms' heading, a keyboard's to
    // Undo.
    if (!byKeyboard) focusStay();
    setToast({
      id: Date.now(),
      message,
      duration: 6000,
      focusAction: byKeyboard,
      action: {
        label: t("roomsProgress.undo"),
        onClick: () => {
          window.history.replaceState(null, "", `${window.location.pathname}${before.search}`);
          setEntry(before.entry);
          setHomeSearch(before.homeSearch);
          if (hotelBefore) savePickDraft(slug, identity, hotelBefore);
          // The rooms and extras exactly as they were, for the allocation they were chosen for.
          setCarried(null);
          setChoices(before.choices);
          setAllocationRevision(before.allocationRevision);
          setExtras(before.extras);
          focusStay();
        },
      },
    });
  };
  // VAY-2347: the tick holds for this price, its rules' evidence and the rooms as named; a new
  // price, an expired one or rooms without names need it again.
  const consentFor =
    quote && quoteRules && quote.rooms.every((room) => roomNames[room.selectionId]?.trim())
      ? JSON.stringify([
          quote.quoteId,
          quote.issuedAt,
          quote.expiresAt,
          quoteRules.quoteEvidenceId,
          quoteRules.guestPolicyEvidenceId,
          quote.rooms.map((room) => roomNames[room.selectionId]),
        ])
      : null;
  const agreed = !!consentFor && !error && agreedTo === consentFor;
  // Until the price runs out: its notice then asks for a new price instead.
  const consentError = !!quote && !error && consentMissedFor === quote.quoteId && !agreed;
  const adultCount = choices.reduce((sum, choice) => sum + (Number(choice.adults) || 0), 0);
  const childCount = choices.reduce((sum, choice) => sum + choice.childAges.length, 0);
  const guestsLine = [
    tReview("stay.adults", { count: adultCount }),
    childCount ? tReview("stay.children", { count: childCount }) : null,
  ]
    .filter(Boolean)
    .join(", ");
  // VAY-2347: once the guest pressed Continue with fields missing, they stay marked until fixed.
  const [detailsTried, setDetailsTried] = useState(false);
  const continueToReview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detailsComplete) {
      const form = event.currentTarget;
      // Marked before focus lands, so the first wrong field is announced with its message.
      flushSync(() => setDetailsTried(true));
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    // Without a price there is nothing to review yet; the price notice says why.
    if (!quote) return;
    trackEvent(slug, "details_completed", {});
    go(next);
  };
  // VAY-2195: a made booking opens its confirmation page, as on the old pages. The page shows
  // what the server has for it; the room and extras names come from this booking.
  const openConfirmation = async ({
    bookingReference,
    requested,
    confirmationUrl,
  }: {
    bookingReference: string;
    requested: boolean;
    confirmationUrl?: string;
  }) => {
    // The steps are done: nothing of them is kept, so Back can't send them again.
    clearBookFlowDraft(slug);
    // A bank transfer or PayPal reservation has its own protected confirmation link.
    if (confirmationUrl) return router.replace(confirmationUrl);
    if (!quote) return;
    const chosen = (addonCatalogue ?? []).filter((addon) =>
      extras?.items.some((item) => item.id === addon.id),
    );
    const item = (id: string) => extras?.items.find((current) => current.id === id);
    const stay = request?.selection;
    const context = {
      hotelName: hotel.name,
      // Each kind of room once: the page puts "2×" in front when more rooms are booked. The meal
      // and the cancellation terms have their own lines there (VAY-2360).
      roomName: Array.from(new Set(summaryRooms.map((room) => room.name))).join(", "),
      guestFirstName: guest.firstName.trim(),
      guestLastName: guest.lastName.trim(),
      guestEmail: guest.email.trim().toLowerCase(),
      paymentMethod: quote.paymentMethod,
      addonIds: chosen.map((addon) => addon.id),
      addonNames: chosen.map((addon) => addon.name),
      addonQuantities: Object.fromEntries(
        chosen.map((addon) => [
          addon.id,
          item(addon.id)!.people.length || Number(item(addon.id)!.quantity) || 1,
        ]),
      ),
      // The days as the booking stores them (VAY-2391): the server dates all but a guest's pick.
      addonDates: Object.fromEntries(
        chosen.map((addon) => [
          addon.id,
          stay ? extraDates(addon, item(addon.id)!, stay) : item(addon.id)!.dates,
        ]),
      ),
    };
    // What the server has for the booking, if it answers quickly; otherwise what this booking knows.
    const answer = await Promise.race([
      bookingService.lookup(slug, bookingReference, context.guestEmail).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    const found = answer?.bookingReference === bookingReference ? answer : null;
    saveLastBooking(
      toConfirmationBooking(
        found ?? {
          bookingReference,
          checkIn: quote.checkIn,
          checkOut: quote.checkOut,
          currency: quote.currency,
          totalAmount: quoteMoneyAmount(quote.totalMinor, quote.currency),
          // As the server would answer: a card is paid when booked, or only held for a request,
          // and what isn't paid yet is still owed.
          paymentStatus:
            quote.paymentMethod === "card"
              ? requested
                ? "authorized"
                : quote.dueLaterMinor === "0"
                  ? "paid"
                  : "partially_paid"
              : "unpaid",
          balanceAmount: quoteMoneyAmount(
            requested ? quote.totalMinor : quote.dueLaterMinor,
            quote.currency,
          ),
          numberOfRooms: quote.rooms.length,
          adults: adultCount,
          children: childCount,
          status: requested ? "pending" : "confirmed",
        },
        context,
      ),
    );
    saveGuestDetails(
      {
        roomTypeId: "",
        guestFirstName: context.guestFirstName,
        guestLastName: context.guestLastName,
        guestEmail: context.guestEmail,
        guestPhone: guest.phone.trim(),
      },
      // VAY-2462: on an agency's address, only this stay's attempts end.
      agency ? slug : undefined,
    );
    router.replace(stayPath(`/booking/${encodeURIComponent(bookingReference)}`));
  };
  const missingDay = (addonCatalogue ?? []).find((addon) =>
    extras?.items.some((item) => item.id === addon.id && extraNeedsDay(addon, item)),
  )?.name;
  const pageDay = (date: string) => formatExtraDay(date, locale);
  // The chosen extras, for "Your stay" (VAY-2416).
  const chosenExtras =
    baseRequest &&
    extras?.scope ===
      replacementExtrasScope(addonCatalogue ?? [], baseRequest.selection, allocationRevision)
      ? (addonCatalogue ?? []).flatMap((addon) => {
          const item = extras.items.find((current) => current.id === addon.id);
          return item ? [{ addon, item }] : [];
        })
      : [];
  const extrasQuoted = quote ? quoteExtrasMinor(quote) : null;
  // Each extra's price only when the shown prices add up to what the quote charges for them.
  const extrasLines = extraLinesMinor(
    chosenExtras.map(({ addon, item }) =>
      extraAmountMinor(addon, item, pagePayment.extras[addon.id]?.price, baseRequest!.selection),
    ),
    extrasQuoted,
  );
  const summaryExtras: SummaryExtra[] = chosenExtras.map(({ addon, item }, index) => ({
    id: addon.id,
    name: addon.name,
    price: extrasLines ? money(String(extrasLines[index]), addon.currency) : null,
    needsDay: extraNeedsDay(addon, item),
  }));
  // Each step continues with a price: a refused one says so above the step's buttons.
  const priceFailed = !!error && !quote;
  // The last price for these choices stays in the summary, struck through, once it has run out.
  const summaryQuote =
    quote ??
    (priceFailed &&
    seenQuote?.identity === requestIdentity &&
    Date.parse(seenQuote.quote.expiresAt) <= serverNow()
      ? seenQuote.quote
      : undefined);
  // VAY-2309: when no way to pay fits the chosen rates the steps say so: other dates when nothing
  // on offer can be paid for these (VAY-2348), else another room. A way they don't take is named,
  // in the guest's language, where the guest can pick another.
  const priceNotice = noWayToPay ? (
    <BookingNotice
      tone="red"
      title={noWayToPayTitle}
      action={{
        label: tPayment(noWayReason === "dates" ? "changeDates" : "chooseAnotherRoom"),
        onClick: backToRooms,
      }}
    >
      {tBookingErrors("nothingBooked")}
    </BookingNotice>
  ) : (
    error &&
    !quote && (
      <BookingNotice
        tone="red"
        title={
          errorCode === "PAYMENT_METHOD_NOT_ACCEPTED" &&
          step === "payment" &&
          offeredMethods.length > 1
            ? tGuestErrors("paymentMethodNotAccepted")
            : // VAY-2348: the hotel's booking window (or VAY-2145's payment deadline) for this way
              // to pay closed since /book opened.
              errorCode === "PAYMENT_METHOD_WINDOW" || errorCode === "MANUAL_PAYMENT_TOO_SOON"
              ? tGuestErrors(
                  offeredMethods.length > 1 ? "paymentMethodWindow" : "paymentMethodWindowOnly",
                )
              : errorTitle
        }
        action={
          refused
            ? { label: tPayment("chooseAnotherRoom"), onClick: backToRooms }
            : { label: tBookingErrors("tryAgain"), onClick: submit }
        }
      >
        {tBookingErrors("nothingBooked")}
      </BookingNotice>
    )
  );
  // VAY-2320: a chosen room sold out at the last step (another booking took it, or the hotel
  // closed the dates). Nothing was stored: say which room, keep a group's other rooms and send
  // the guest back to choose again.
  const soldOutNotice = (roomTypeIds: string[]) => {
    const gone = choices.flatMap((choice, index) =>
      roomTypeIds.includes(roomOf(choice)?.roomTypeId ?? "") ? [index + 1] : [],
    );
    const names = Array.from(
      new Set(
        roomTypeIds.flatMap((id) => {
          const name = rooms?.find((room) => room.roomTypeId === id)?.name;
          return name ? [name] : [];
        }),
      ),
    );
    const chooseAgain = () => {
      const params = new URLSearchParams(homeSearch);
      if (fromPicks)
        releaseSoldOutPicks(
          slug,
          pickIdentity({
            checkIn: params.get("checkIn") ?? "",
            checkOut: params.get("checkOut") ?? "",
            promoCode: params.get("promoCode"),
          }),
          roomTypeIds,
        );
      router.push(stayPath(`/?${homeSearch}`));
    };
    return (
      <div
        role="alert"
        data-testid="rooms-sold-out"
        className="space-y-2 rounded-2xl border-[1.5px] border-red-200 bg-red-50 p-5"
      >
        <p className="font-bold text-red-700">
          {tGroup("soldOutTitle", { rooms: names.join(", ") || tGroup("aRoom") })}
        </p>
        <p className="text-sm text-gray-800">
          {tGroup("soldOutBody")}{" "}
          {fromPicks && choices.length > gone.length && tGroup("othersKept")}
        </p>
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <button type="button" className={button} onClick={chooseAgain}>
            {fromPicks && gone.length === 1
              ? tGroup("chooseAgainFor", { number: gone[0]! })
              : tGroup("chooseAgain")}
          </button>
          <button
            type="button"
            className="text-sm font-semibold text-gray-700 underline"
            onClick={() => router.push(stayPath("/"))}
          >
            {tGroup("newSearch")}
          </button>
        </div>
      </div>
    );
  };
  // VAY-2416: "Your stay" on Extras, Details and Review, with the step's button at its bottom.
  const summary = {
    rooms: summaryRooms,
    guests: guestsLine,
    // The price's own times once known; the hotel's otherwise.
    rules:
      knownRules ??
      (hotel?.checkInTime
        ? { checkInTime: hotel.checkInTime, checkOutTime: hotel.checkOutTime }
        : null),
    formatMoney: money,
    checkIn,
    checkOut,
    extras: summaryExtras,
    box: pricedOption?.box,
    pending: loading
      ? tReview("checkingPrice")
      : missingDay
        ? tAddons("chooseDayForTotal")
        : undefined,
    onChangeRoom: changeRoom,
    perk,
  };
  // VAY-2495: Extras and Details have the slim bar on phones: how the guest pays beside the total,
  // the cancellation policy in its sheet (one sentence each), and "Continue" for the button (its
  // name stays whole).
  const sheetPolicies = quote ? policyBlocks(quote, { today: hotelDate, roomNames }) : [];
  const slimBar = {
    slim: true,
    notice: priceNotice,
    payLabel: pricedOption?.title,
    policy:
      quote && sheetPolicies.length ? (
        <div className="space-y-2">
          {sheetPolicies.map((block) => (
            <CancellationPolicy
              key={block.key}
              block={block}
              titled={sheetPolicies.length > 1}
              formatMoney={(minor) => chargedMoney(minor, quote.currency)}
              compact
            />
          ))}
        </div>
      ) : null,
  };
  const slimLabel = (label: string) => (
    <>
      <span className="lg:hidden">{tReview("stay.continueShort")}</span>
      <span className="max-lg:hidden">{label}</span>
    </>
  );
  const extrasLabel =
    addonError || !chosenExtras.length
      ? tAddons("continueWithoutExtras")
      : tAddons("continueToDetails");
  // VAY-2391: with an extra still waiting for its day, Continue says what's missing instead of
  // going on. A refused price says so right above it, in view (VAY-2309).
  const extrasAction = (
    <button
      type="button"
      aria-label={extrasLabel}
      className={stayButton(!!missingDay)}
      disabled={!missingDay && (addons === null || !quote)}
      onClick={() => {
        if (missingDay) {
          setExtrasTried(true);
          // The card that still needs its day may be out of view.
          document
            .querySelector(`article[aria-label="${CSS.escape(missingDay)}"]`)
            ?.scrollIntoView({ block: "center", behavior: "smooth" });
          return;
        }
        trackEvent(slug, "addons_step_passed", {
          extrasShown: true,
          extrasChosen: !!addons?.length,
        });
        go(next);
      }}
    >
      {slimLabel(extrasLabel)}
    </button>
  );
  const extrasHint = extrasTried && missingDay && (
    <p role="alert" className="text-sm text-amber-700">
      {tAddons("chooseDayFor", { name: missingDay })}
    </p>
  );
  // Review: an expired, refused or changed price, said above the tick and Confirm. "Checking
  // price…" shows in the total's place.
  const reviewNotice =
    error && quote && !attemptOpen ? (
      <BookingNotice
        tone="amber"
        title={errorTitle}
        action={{ label: tBookingErrors("getUpdatedPrice"), onClick: submit }}
      >
        {tBookingErrors("keptBody")}
      </BookingNotice>
    ) : error && !attemptOpen ? (
      priceNotice
    ) : priceChange && quote ? (
      <BookingNotice
        tone="amber"
        title={tBookingErrors("priceChangedTitle", {
          from: priceChange,
          to: money(quote.totalMinor, quote.currency),
        })}
      >
        {tBookingErrors("priceChangedBody")}
      </BookingNotice>
    ) : null;
  const titles: Record<BookStep, string> = {
    rooms: tGroup("title"),
    extras: tAddons("title"),
    details: tDetails("title"),
    payment: tReview("title"),
  };

  return (
    <BookShell
      steps={steps}
      current={step}
      languageLocked={attemptOpen}
      // The rates' credit follows the price's currency (an agency's stay can differ from its page's).
      amountsCurrency={(quote ?? summaryQuote)?.currency}
      back={
        !settled || step === "rooms"
          ? undefined
          : step === "extras"
            ? { label: tDetails("backToRooms"), onClick: backToRooms }
            : step === "details"
              ? {
                  label: previous === "extras" ? tDetails("backToExtras") : tDetails("backToRooms"),
                  onClick: () => (previous === "rooms" ? backToRooms() : goBack(previous)),
                }
              : {
                  label: tReview("backToDetails"),
                  onClick: () => goBack("details"),
                  disabled: attemptOpen,
                }
      }
      rooms={settled ? { onClick: backToRooms, disabled: attemptOpen } : undefined}
      exit={{ label: tDetails("backToRooms"), onClick: backToRooms }}
      title={titles[step]}
      subtitle={step === "extras" ? tCheckout("extrasSubtitle") : undefined}
    >
      <div className="space-y-6">
        {step !== "rooms" && !settled ? (
          <p role="status">{tCheckout("loadingBooking")}</p>
        ) : step !== "rooms" ? null : catalogError ? (
          // VAY-2164: in the steps' red box and the guest's language.
          <BookingNotice
            tone="red"
            title={tBookingErrors("roomsFailedTitle")}
            action={{
              label: tBookingErrors("tryAgain"),
              onClick: () => setReload((value) => value + 1),
            }}
          >
            {tBookingErrors("roomsFailedBody")}
          </BookingNotice>
        ) : rooms === null ? (
          <p role="status">{tCheckout("loadingRooms")}</p>
        ) : rooms.length === 0 ? (
          <p role="status">{tCheckout("noRooms")}</p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-6">
              <RoomGuestsStep
                choices={choices}
                rooms={rooms}
                quote={quote ?? null}
                checkIn={checkIn}
                timezone={hotel?.timezone}
                childMaxAge={Math.max(0, (hotel?.guestTypeSettings?.adultAgeThreshold ?? 18) - 1)}
                changeRoomsHref={stayPath(`/?${homeSearch}`)}
                formatMoney={money}
                onChange={(selectionId, patch) =>
                  changeChoices((current) =>
                    current.map((choice) =>
                      choice.selectionId === selectionId ? { ...choice, ...patch } : choice,
                    ),
                  )
                }
              />
              {priceNotice}
              <div className="flex justify-end">
                <button
                  type="button"
                  className={button}
                  disabled={!roomsComplete || !settled || guestProblems}
                  onClick={() => {
                    passMissingExtras();
                    go(next);
                  }}
                >
                  {tGroup("continue")}
                </button>
              </div>
            </div>
            <div className="lg:col-span-1">
              {quote && (
                <StaySummary
                  quote={quote}
                  charged={chargedFor(quote)}
                  perk={perk}
                  rooms={summaryRooms}
                  guests={guestsLine}
                  rules={knownRules}
                  formatMoney={money}
                  // Only once the hotel's own ways are known, not the defaults.
                  methods={pagePaymentLoaded ? offeredMethods : undefined}
                />
              )}
            </div>
          </div>
        )}
        {settled && step === "extras" && (
          <CheckoutColumns
            card={
              <StaySummary
                {...summary}
                {...slimBar}
                quote={quote ?? undefined}
                charged={chargedFor(quote ?? undefined)}
                onRemoveRoom={fromPicks && summaryRooms.length > 1 ? removeRoomFromExtras : null}
                action={extrasAction}
                hint={extrasHint}
              />
            }
          >
            {addonError ? (
              <BookingNotice
                tone="red"
                title={tBookingErrors("extrasFailedTitle")}
                action={{
                  label: tBookingErrors("tryAgain"),
                  onClick: () => setAddonReload((value) => value + 1),
                }}
              >
                {tBookingErrors("extrasFailedBody")}
              </BookingNotice>
            ) : (
              baseRequest && (
                <ExtrasStep
                  catalogue={addonCatalogue ?? []}
                  display={pagePayment.extras}
                  showCategories={pagePayment.groupExtras}
                  selection={baseRequest.selection}
                  allocationRevision={allocationRevision}
                  value={extras}
                  onChange={(value) => {
                    setExtras(value);
                    setExtrasTried(false);
                  }}
                  attention={extrasTried}
                  formatMoney={money}
                  formatDay={pageDay}
                  formatNotice={(hours) => tAddons("needsNotice", { hours })}
                  labels={{
                    seeDetails: tAddons("seeDetails"),
                    add: tAddons("add"),
                    added: tAddons("added"),
                    remove: tAddons("remove"),
                    previousPhoto: tAddons("previousPhoto"),
                    nextPhoto: tAddons("nextPhoto"),
                    showPhoto: (number) => tAddons("showPhoto", { number }),
                    upToGuests: (count) => tAddons("upToGuests", { count }),
                    close: tAddons("closeDetails"),
                    inYourStay: (detail) => tAddons("inYourStay", { detail }),
                    groupsUpTo: (count) => tAddons("groupsUpTo", { count }),
                    tooSoon: (notice) => tAddons("tooSoonForStay", { notice }),
                    scheduledAutomatically: tAddons("scheduledAutomatically"),
                    arrivalDay: (day) => tAddons("arrivalDay", { day }),
                    departureDay: (day) => tAddons("departureDay", { day }),
                    everyDay: tAddons("everyDay"),
                    nights: (count) => tAddons("nights", { count }),
                    anytime: tAddons("anytime"),
                    noDateNeeded: tAddons("noDateNeeded"),
                    whichDay: tAddons("whichDay"),
                    chooseADay: tAddons("chooseDayToContinue"),
                    notOnYourDates: tAddons("notOnYourDates"),
                    dayOn: (name, day) => tAddons("dayOn", { name, day }),
                    optionalExtras: tCheckout("optionalExtras"),
                    allExtras: tCheckout("allExtras"),
                    categories: {
                      dining: tAddons("dining"),
                      experience: tAddons("experience"),
                      transport: tAddons("transport"),
                      wellness: tAddons("wellness"),
                      other: tCheckout("categoryOther"),
                    },
                    guests: (count) => tCheckout("extraGuests", { count }),
                    fewer: (name) => tCheckout("extraFewer", { name }),
                    more: (name) => tCheckout("extraMore", { name }),
                    removeNamed: (name) => tCheckout("extraRemove", { name }),
                    addNamed: (name) => tCheckout("extraAdd", { name }),
                    unit: (perPerson, perNight) =>
                      tCheckout(
                        perPerson
                          ? perNight
                            ? "unitPersonNight"
                            : "unitPerson"
                          : perNight
                            ? "unitNight"
                            : "unitStay",
                      ),
                  }}
                />
              )
            )}
          </CheckoutColumns>
        )}
        <Toast toast={toast} onClose={() => setToast(null)} />
        {settled && step === "details" && (
          // VAY-2347: the form, then "Your stay" with Continue (a bar on a phone). Continue is always
          // pressable; missing fields are marked and the first one gets focus.
          <form noValidate onSubmit={continueToReview}>
            {/* VAY-2495: on a phone the stay sits in one small card above the form. */}
            <StayBrief
              rooms={summaryRooms}
              checkIn={checkIn}
              checkOut={checkOut}
              guests={guestsLine}
              image={hotel?.images?.[0]}
              onEdit={backToRooms}
              locked={attemptOpen}
            />
            <CheckoutColumns
              card={
                <StaySummary
                  {...summary}
                  {...slimBar}
                  // The stay is in the small card above: the phone's sheet is the price.
                  brief
                  quote={quote ?? undefined}
                  charged={chargedFor(quote ?? undefined)}
                  action={
                    // Pressable while fields are missing, so it can mark them; with everything
                    // filled in it waits for the price, which step 3 needs.
                    <button
                      type="submit"
                      aria-label={tDetails("continue")}
                      className={stayButton()}
                      disabled={detailsComplete && !quote}
                    >
                      {slimLabel(tDetails("continue"))}
                    </button>
                  }
                />
              }
            >
              {guestRulesQuote.failed && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"
                >
                  <p>{tDetails("rulesFailed")}</p>
                  <button
                    type="button"
                    className="mt-2 font-semibold underline"
                    onClick={guestRulesQuote.retry}
                  >
                    {tDetails("retry")}
                  </button>
                </div>
              )}
              <GuestDetailsForm
                value={guest}
                onChange={setGuest}
                rules={knownRules}
                locked={attemptOpen}
                showErrors={detailsTried}
              />
            </CheckoutColumns>
          </form>
        )}
        {settled && step === "payment" && (
          <CheckoutColumns
            card={
              <StaySummary
                {...summary}
                quote={summaryQuote}
                charged={chargedFor(summaryQuote)}
                expired={!!error}
                locked={attemptOpen}
                action={
                  // VAY-2416: the one tick right above Confirm.
                  <div className="space-y-3">
                    {reviewNotice}
                    {quote && (
                      <BookingConsent
                        quote={quote}
                        roomNames={roomNames}
                        today={hotelDate}
                        termsText={pagePayment.termsText}
                        agreed={agreed}
                        disabled={!consentFor || !!error}
                        errorId={consentError ? consentErrorId : undefined}
                        onAgree={(checked) => setAgreedTo(checked ? consentFor : null)}
                        status={quoteRules && !consentFor ? tBefore("roomsMissing") : undefined}
                      />
                    )}
                    <div ref={setConfirmSlot} />
                  </div>
                }
              />
            }
          >
            <PaymentStep
              guestName={`${guest.firstName} ${guest.lastName}`}
              guestEmail={guest.email}
              guestPhone={guest.phone}
              onChangeDetails={() => goBack("details")}
              method={method}
              options={methodOptions}
              unavailable={noWayToPay ? priceNotice : null}
              onMethod={setPayment}
              locked={attemptOpen}
              showExplanation={!!quote && quote.paymentMethod === method}
              // VAY-2416: what the price says sits in "Your stay", above the tick and Confirm.
              notice={null}
              beforeYouBook={
                quote && (
                  <BeforeYouBook
                    quote={quote}
                    disclosure={quoteRules}
                    rulesFailed={guestRulesQuote.failed}
                    onRetryRules={guestRulesQuote.retry}
                    roomNames={roomNames}
                    today={hotelDate}
                    hotelCountry={hotelCountry}
                    termsText={pagePayment.termsText}
                    formatMoney={(minor) => chargedMoney(minor, quote.currency)}
                  />
                )
              }
              confirm={
                quote && (
                  <ReplacementBookingConfirmation
                    key={quote.quoteId}
                    slug={slug}
                    quote={quote}
                    disclosure={agreed ? quoteRules : null}
                    guest={
                      guestComplete(guest, rulesForQuote)
                        ? acceptanceGuest(guest, rulesForQuote)
                        : null
                    }
                    termsAccepted={agreed}
                    attempt={attempt}
                    onAttemptChange={setAttempt}
                    onBooked={openConfirmation}
                    conciergeOffer={offerStay?.token ?? null}
                    onNewPrice={submit}
                    soldOutNotice={soldOutNotice}
                    label={pricedOption?.button}
                    busyLabel={pricedOption?.busy}
                    actionSlot={confirmSlot}
                    buttonClassName={stayButton()}
                    hints={{ details: tBefore("hintDetails"), agree: tBefore("hintAgree") }}
                    onConsentMissing={
                      // Only while the box can be ticked: an expired price, rules that didn't
                      // load or a room without its name keep Confirm off, as before.
                      !error && consentFor
                        ? () => {
                            // The box is marked before focus lands, so it is announced.
                            flushSync(() => setConsentMissedFor(quote.quoteId));
                            document
                              .querySelector<HTMLInputElement>(
                                "input[data-consent]:not(:checked):not(:disabled)",
                              )
                              ?.focus();
                          }
                        : undefined
                    }
                  />
                )
              }
            />
          </CheckoutColumns>
        )}
      </div>
    </BookShell>
  );
}

/** VAY-2416: a checkout step on the left and its "Your stay" card, with the step's button, on the
 * right. On phones the card is a bar fixed to the bottom of the screen. */
function CheckoutColumns({ card, children }: { card: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-6">{children}</div>
      <div>{card}</div>
    </div>
  );
}
