"use client";

import { useEffect, useRef, useState } from "react";
// Ready photo sizes when the booking API names them, else next/image as before (VAY-2666).
import Image from "@/components/ReadyImage";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { usePromoErrorText } from "@/lib/promoMessage";
import StayHero from "@/components/booking/StayHero";
import StaySearchCard, { type SearchPanel } from "@/components/booking/StaySearchCard";
import PromoField from "@/components/booking/PromoField";
import StayRooms from "@/components/booking/StayRooms";
import PropertyGallery from "@/components/booking/PropertyGallery";
import { useWideScreen } from "@/components/booking/AccommodationViews";
import Toast from "@/components/booking/Toast";
import AgencyNearbyStays from "@/components/agency/AgencyNearbyStays";
import BookingNavigation from "@/components/layout/BookingNavigation";
import AnalyticsConsent from "@/components/AnalyticsConsent";
import { StayHotelProvider, useHotel, useSlug, useStayPath } from "@/contexts/HotelContext";
import { Link } from "@/i18n/navigation";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useStayRooms, type StayRoomsModel } from "@/lib/hooks/useStayRooms";
import { overviewHref, stayTypeName } from "@/lib/agencyOverview";
import { calculateNights, ensureMinOneNight } from "@/lib/utils";
import { hotelService } from "@/services/api/hotel";
import { trackEvent, trackPageView } from "@/services/api/tracking";
import { onAnalyticsAllowed } from "@/services/api/analyticsConsent";
import { quoteMoneyAmount } from "@/services/api/replacementOffers";
import { encodePick } from "@/lib/roomPicker";
import type { AgencyPage, AgencyStay } from "@/services/api/agencyPage";

/** Google Maps' browser key; without one, the stay page has no map. */
const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() ?? "";

interface AppliedPromo {
  code: string;
  discountType: string;
  discountValue: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (daysFromToday: number) => {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * One stay of an agency's page on the agency's address (VAY-2461, Timo's desktop prototype): the
 * agency's header, the search card, a compact box for the stay ("← All stays", name, type, area
 * and what it has, Gallery), and the stay's rooms exactly as on its own page. A room chosen shows
 * a dark bar with the choice and its total; Continue opens the stay's checkout, here on the
 * agency's address under the stay (VAY-2462). On a phone (Timo's mobile prototype, VAY-2463) the
 * page starts with the agency's slim bar instead of the hero, as checkout does; the search card
 * stays where it is, the box is compact and the choice is a white bar along the bottom.
 */
export default function AgencyStayPage({ agency, stay }: { agency: AgencyPage; stay: AgencyStay }) {
  const wide = useWideScreen();
  return (
    // Clipped, not hidden, as on the overview: a hidden overflow would stop sticky parts.
    // The bottom padding keeps the page's end clear of the choice bar while it is up.
    <div className="min-h-screen bg-white overflow-x-clip pb-[var(--fixed-bottom-bar,0px)]">
      {wide ? (
        <StayHero
          image={agency.header.imageUrl}
          alt={agency.page.title}
          heading={agency.page.title}
          subtext={agency.page.description}
          navigation={<BookingNavigation showGallery />}
        />
      ) : (
        <BookingNavigation solid />
      )}
      <StayHotelProvider slug={stay.slug}>
        <StayContent agency={agency} stay={stay} />
        {/* VAY-2462: this stay's events (its rooms and checkout) are recorded with its own choice. */}
        <AnalyticsConsent />
      </StayHotelProvider>
    </div>
  );
}

function StayContent({ agency, stay }: { agency: AgencyPage; stay: AgencyStay }) {
  const th = useTranslations("home");
  const promoErrorText = usePromoErrorText();
  const tc = useTranslations("common");
  const { hotel } = useHotel();
  const { slug } = useSlug();
  const searchParams = useSearchParams();
  const { approximate } = useCurrency();
  const wide = useWideScreen();
  // VAY-2462: the stay's funnel starts here, as on its own page (a session counts from its visit);
  // its events say they came through the agency's page. "Allow" starts a first visit then.
  useEffect(() => {
    trackPageView(slug);
    trackEvent(slug, "page_visit", {});
    return onAnalyticsAllowed(slug, () => trackEvent(slug, "page_visit", {}));
  }, [slug]);

  // The agency's search, as its stay card linked here (`stayHref`), else tomorrow for one night.
  const [initialDates] = useState(() =>
    ensureMinOneNight(
      searchParams.get("checkIn") || localDate(1),
      searchParams.get("checkOut") || localDate(2),
    ),
  );
  const [checkIn, setCheckIn] = useState(initialDates.checkIn);
  const datesSearchedSent = useRef(false);
  const [checkOut, setCheckOut] = useState(initialDates.checkOut);
  // The agency's own search, for "All stays" and the nearby stays: its room count and code when
  // this stay needed others (`stayHref`'s agencyRooms, agencyPromo).
  const [agencySearch] = useState(() => {
    const rooms = Number(searchParams.get("agencyRooms") ?? searchParams.get("rooms") ?? "1");
    return {
      rooms: Number.isInteger(rooms) && rooms >= 1 && rooms <= 9 ? rooms : 1,
      promoCode: (searchParams.get("agencyPromo") ?? searchParams.get("promoCode"))?.trim() || null,
    };
  });
  const [adults, setAdults] = useState(() => parseInt(searchParams.get("adults") || "2"));
  const [children, setChildren] = useState(() => parseInt(searchParams.get("children") || "0"));
  const guestTypeSettings = hotel.guestTypeSettings ?? {
    adultAgeThreshold: 18,
    childrenEnabled: true,
  };
  const effectiveChildren = guestTypeSettings.childrenEnabled ? children : 0;
  const [panel, setPanel] = useState<SearchPanel>(null);
  const [promoCode, setPromoCode] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<AppliedPromo | null>(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoError, setPromoError] = useState("");
  const promoCodesEnabled = hotel.promoCodesEnabled !== false;
  // A code the agency's search applied here comes along, checked as on the stay's own page.
  useEffect(() => {
    const code = searchParams.get("promoCode");
    if (!code) return;
    let live = true;
    setPromoCode(code);
    hotelService
      .validatePromoCode(slug, code, { checkIn: initialDates.checkIn || undefined })
      .then((result) => {
        if (live && result.valid)
          setAppliedPromo({
            code: result.code,
            discountType: result.discountType!,
            discountValue: result.discountValue!,
          });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Once per visit, from the address it came with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // The choice to take to checkout ("?checkIn=…&offer=…"), shown in the bar until Continue.
  const [chosen, setChosen] = useState<string | null>(null);
  const model = useStayRooms({
    slug,
    hotel,
    checkIn,
    checkOut,
    adults,
    children: effectiveChildren,
    promoCode: appliedPromo?.code ?? null,
    book: setChosen,
  });
  const {
    rooms,
    roomsFailed,
    reloadCatalog,
    roomCount,
    fewestRooms,
    pickMode,
    slots,
    changeRoomCount,
    changeSplit,
    toast,
    setToast,
  } = model;
  // Another search makes the choice stale.
  const searchKey = JSON.stringify([checkIn, checkOut, adults, effectiveChildren, appliedPromo]);
  const [lastSearch, setLastSearch] = useState(searchKey);
  if (searchKey !== lastSearch) {
    setLastSearch(searchKey);
    setChosen(null);
  }
  const openGuests = () => {
    setPanel("guests");
    document.getElementById("stay-search")?.scrollIntoView({ block: "start" });
  };
  const editDates = () => {
    setPanel("calendar");
    const search = document.getElementById("stay-search");
    search?.scrollIntoView({ block: "start" });
    search?.querySelector("button")?.focus({ preventScroll: true });
  };
  const location =
    typeof window === "undefined"
      ? { protocol: "https:", host: "", pathname: "/" }
      : window.location;
  // Back to all stays with the agency's search: this page's dates and guests (its children too,
  // where this stay takes none), the agency's room count and its code.
  const overview = new URLSearchParams({ checkIn, checkOut, adults: String(adults) });
  if (children > 0) overview.set("children", String(children));
  const overviewRooms = Math.min(agencySearch.rooms, adults);
  if (overviewRooms > 1) overview.set("rooms", String(overviewRooms));
  const overviewPromo = appliedPromo?.code ?? agencySearch.promoCode;
  if (overviewPromo) overview.set("promoCode", overviewPromo);
  // The bar shows a choice only while it is the one on screen: one room, or every room of the
  // group chosen with these guests (another room count, split or room makes it stale).
  const current = (choice: string | null) => {
    if (!choice) return null;
    const params = new URLSearchParams(choice);
    const picks = params.getAll("pick");
    if (!picks.length) return model.pickMode ? null : choice;
    if (!model.pickMode || !model.allChosen || params.get("rooms") !== String(roomCount))
      return null;
    const onScreen = model.picks.map(
      (pick, index) =>
        pick && encodePick({ ...model.slots[index]!, publicOfferKey: pick.publicOfferKey }),
    );
    return onScreen.length === picks.length && onScreen.every((pick, i) => pick === picks[i])
      ? choice
      : null;
  };
  const shownChoice = current(chosen);
  // VAY-2462: checkout runs here, under the stay; the agency's own room count and code go along,
  // so the way back from it keeps the agency's search.
  const stayPath = useStayPath();
  const checkoutHref = (() => {
    if (!shownChoice) return null;
    const params = new URLSearchParams(shownChoice);
    for (const name of ["agencyRooms", "agencyPromo"]) {
      const value = searchParams.get(name);
      if (value) params.set(name, value);
    }
    return stayPath(`/book?${params}`);
  })();

  const box = (
    <StayBox
      stay={stay}
      back={overviewHref(location, agency.slug, `?${overview}`)}
      hotelName={hotel.name}
      mapLink={agency.stayPage.map && !!MAPS_KEY && !!stay.map}
      wide={wide}
    />
  );
  return (
    <>
      <StaySearchCard
        stickyOnTablets={false}
        heroOnPhones={false}
        panel={panel}
        onPanel={setPanel}
        checkIn={checkIn}
        checkOut={checkOut}
        nights={calculateNights(checkIn, checkOut)}
        onDates={(ci, co) => {
          // VAY-2594: the funnel's "Searched dates" step, once per page load: only the first
          // counts, and each send uses up the session's event limit.
          if (!datesSearchedSent.current && (ci !== checkIn || co !== checkOut)) {
            datesSearchedSent.current = true;
            trackEvent(slug, "dates_searched", {});
          }
          setCheckIn(ci);
          setCheckOut(co);
        }}
        adults={adults}
        childCount={effectiveChildren}
        guestsNote={pickMode ? th("roomsCount", { count: roomCount }) : tc("guests")}
        guestsAside={pickMode ? th("roomsCount", { count: roomCount }) : undefined}
        guests={{
          adultAgeThreshold: guestTypeSettings.adultAgeThreshold,
          childrenEnabled: guestTypeSettings.childrenEnabled,
          onUpdate: (a, c) => {
            setAdults(a);
            setChildren(c);
          },
          rooms: rooms?.length
            ? {
                count: roomCount,
                fewest: fewestRooms,
                onChange: changeRoomCount,
                split: slots,
                onSplit: changeSplit,
              }
            : undefined,
        }}
        promo={
          promoCodesEnabled && (
            <PromoField
              applied={
                appliedPromo && {
                  code: appliedPromo.code,
                  discount:
                    appliedPromo.discountType === "percentage"
                      ? ` (-${appliedPromo.discountValue}%)`
                      : ` (-${appliedPromo.discountValue})`,
                }
              }
              onRemove={() => {
                setAppliedPromo(null);
                setPromoCode("");
                setPromoError("");
                const params = new URLSearchParams(window.location.search);
                if (params.has("promoCode")) {
                  params.delete("promoCode");
                  window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
                }
              }}
              open={panel === "promo"}
              onOpen={() => setPanel("promo")}
              onClose={() => setPanel(null)}
              value={promoCode}
              onChange={(value) => {
                setPromoCode(value);
                setPromoError("");
              }}
              onApply={async () => {
                if (!promoCode.trim()) return;
                setPromoLoading(true);
                setPromoError("");
                try {
                  const result = await hotelService.validatePromoCode(slug, promoCode, {
                    checkIn: checkIn || undefined,
                  });
                  if (result.valid) {
                    setAppliedPromo({
                      code: result.code,
                      discountType: result.discountType!,
                      discountValue: result.discountValue!,
                    });
                    setPanel(null);
                  } else setPromoError(promoErrorText(result.message));
                } catch {
                  setPromoError(promoErrorText());
                } finally {
                  setPromoLoading(false);
                }
              }}
              loading={promoLoading}
              error={promoError}
            />
          )
        }
        onCheck={() => {
          if (roomsFailed) reloadCatalog();
          document
            .getElementById(wide ? "rooms" : "stay-intro")
            ?.scrollIntoView({ behavior: "smooth" });
        }}
      />

      {/* A phone has "All stays" and the box first, before the rooms' heading (VAY-2463). */}
      {!wide && (
        <div id="stay-intro" className="mx-auto max-w-7xl scroll-mt-4 px-4 pt-6 sm:px-6">
          {box}
        </div>
      )}
      <StayRooms
        model={model}
        onEditDates={editDates}
        onEditGuests={openGuests}
        intro={wide ? box : undefined}
        conversionNote
      />

      <AgencyNearbyStays
        agency={agency}
        stay={stay}
        search={{
          checkIn,
          checkOut,
          adults,
          children,
          rooms: overviewRooms,
          promoCode: overviewPromo,
        }}
        mapsKey={MAPS_KEY}
      />

      <ChoiceBar
        stay={stay}
        model={model}
        chosen={shownChoice}
        approximate={approximate}
        href={checkoutHref}
        nights={calculateNights(checkIn, checkOut)}
        wide={wide}
      />
      <Toast toast={toast} onClose={() => setToast(null)} />
    </>
  );
}

/** The stay at a glance (Timo's prototype): photo, back to all stays, name and type, area and
 * what it has, and its photos. On a phone (`wide` false, the mobile prototype) "All stays" comes
 * first, then a compact box with Gallery and Map side by side; its name is the page's heading
 * there, as no hero names the agency. */
function StayBox({
  stay,
  back,
  hotelName,
  mapLink,
  wide,
}: {
  stay: AgencyStay;
  back: string;
  hotelName: string;
  /** "Map" scrolls to the stay's map below the rooms. */
  mapLink: boolean;
  wide: boolean;
}) {
  const t = useTranslations("agency");
  const tm = useTranslations("locationMap");
  const tg = useTranslations("home.gallery");
  const type = stay.propertyType ? stayTypeName(stay.propertyType, t) : null;
  const facts = [
    stay.area,
    stay.privatePool && t("privatePool"),
    stay.units !== null &&
      t(stay.propertyType === "villa" ? "villas" : "units", { count: stay.units }),
  ].filter(Boolean);
  const mapIcon = (
    <svg
      aria-hidden="true"
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" />
      <path d="M9 4v14M15 6v14" />
    </svg>
  );
  const gallery = new Set(stay.photos.filter(Boolean)).size >= 2;
  if (!wide)
    return (
      <>
        <a
          href={back}
          className="mb-2 flex min-h-[44px] w-fit items-center gap-1 text-[15px] font-semibold text-gray-900"
        >
          <svg
            aria-hidden="true"
            className="h-[18px] w-[18px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {t("allStays")}
        </a>
        <section
          aria-labelledby="stay-name"
          data-testid="agency-stay-box"
          className="flex flex-col gap-3 rounded-[18px] border border-gray-200 p-3"
        >
          <div className="flex items-center gap-3">
            <div className="relative h-[70px] w-[92px] shrink-0 overflow-hidden rounded-xl bg-gray-200">
              {stay.photoUrl && (
                <Image src={stay.photoUrl} alt="" fill sizes="92px" className="object-cover" />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 id="stay-name" className="text-lg font-bold leading-snug text-gray-900">
                  {stay.name}
                </h1>
                {type && (
                  <span className="rounded-full border border-gray-300 bg-gray-100 px-2 py-px text-xs text-gray-700">
                    {type}
                  </span>
                )}
              </div>
              {facts.length > 0 && <p className="text-sm text-gray-500">{facts.join(" · ")}</p>}
            </div>
          </div>
          {/* Two equal halves; the gallery's own button fills its half. It shows from two
              photos up (PropertyGallery). */}
          {(gallery || mapLink) && (
            <div
              className={`grid gap-2 [&_button]:h-11 [&_button]:w-full [&_button]:justify-center ${
                gallery && mapLink ? "grid-cols-2" : "grid-cols-1"
              }`}
            >
              {gallery && (
                <div className="min-w-0">
                  <PropertyGallery
                    hotelName={hotelName}
                    images={stay.photos}
                    outline
                    label={`${tg("open")}: ${stay.name}`}
                  />
                </div>
              )}
              {mapLink && (
                <a
                  href="#stay-map"
                  className="flex h-11 items-center justify-center gap-2 rounded-full border border-gray-300 bg-white px-[18px] text-[15px] font-semibold text-[#1F2427] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  {mapIcon}
                  {tm("viewMap")}
                </a>
              )}
            </div>
          )}
        </section>
      </>
    );
  return (
    <section
      aria-labelledby="stay-name"
      data-testid="agency-stay-box"
      className="mb-7 flex flex-wrap items-center gap-5 rounded-[20px] border border-gray-200 p-4"
    >
      <div className="relative h-[104px] w-[148px] shrink-0 overflow-hidden rounded-[14px] bg-gray-200">
        {stay.photoUrl && (
          <Image src={stay.photoUrl} alt="" fill sizes="148px" className="object-cover" />
        )}
      </div>
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1">
        <a
          href={back}
          className="flex min-h-[32px] items-center gap-1 self-start text-sm font-semibold text-gray-500 hover:text-gray-900"
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {t("allStays")}
        </a>
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 id="stay-name" className="text-2xl font-bold text-gray-900">
            {stay.name}
          </h2>
          {type && (
            <span className="rounded-full border border-gray-300 bg-gray-100 px-2.5 py-0.5 text-sm text-gray-700">
              {type}
            </span>
          )}
        </div>
        {facts.length > 0 && <p className="text-[15px] text-gray-500">{facts.join(" · ")}</p>}
      </div>
      <div className="flex items-center gap-2.5">
        <PropertyGallery
          hotelName={hotelName}
          images={stay.photos}
          outline
          label={`${tg("open")}: ${stay.name}`}
        />
        {mapLink && (
          <a
            href="#stay-map"
            className="flex h-10 items-center gap-2 rounded-full border border-gray-300 bg-white px-[18px] text-[15px] font-semibold text-[#1F2427] hover:bg-[#F0F1F1] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            {mapIcon}
            {tm("viewMap")}
          </a>
        )}
      </div>
    </section>
  );
}

/** The choice made, with its total when the cards priced it, and Continue (Timo's dark bar). Its
 * announcement stays on the page, so a screen reader says each choice as it is made. */
function ChoiceBar({
  stay,
  model,
  chosen,
  approximate,
  href,
  nights,
  wide,
}: {
  stay: AgencyStay;
  model: StayRoomsModel;
  chosen: string | null;
  approximate: (amount: number, currency: string) => string | null;
  href: string | null;
  nights: number;
  wide: boolean;
}) {
  const t = useTranslations("agency");
  const params = new URLSearchParams(chosen ?? "");
  const offer = params.get("offer");
  const room = offer
    ? model.rooms?.find((one) => one.offers.some((rate) => rate.publicOfferKey === offer))
    : undefined;
  // One room: the rate's total as its card shows it. A group's rooms are priced on checkout.
  const priced = room
    ? model
        .roomPrices(room)
        ?.offers.find((rate) => rate.publicOfferKey === offer && rate.status === "priced")
    : undefined;
  const total =
    priced && priced.status === "priced"
      ? (() => {
          const amount = quoteMoneyAmount(priced.totalMinor, priced.currency);
          return (
            approximate(amount, priced.currency) ??
            new Intl.NumberFormat("en-GB", { style: "currency", currency: priced.currency }).format(
              amount,
            )
          );
        })()
      : null;
  const line = room
    ? room.name
    : model.picks
        .flatMap((pick, index) => {
          const picked = pick && model.rooms?.find((one) => one.roomTypeId === pick.roomTypeId);
          return picked ? [t("roomLine", { number: index + 1, name: picked.name })] : [];
        })
        .join(" · ");
  return (
    <>
      <p role="status" className="sr-only">
        {chosen ? [stay.name, line, total].filter(Boolean).join(", ") : ""}
      </p>
      {chosen && href && (
        <Bar
          name={stay.name}
          line={line}
          total={total}
          hasAddons={model.hasAddons}
          href={href}
          nights={nights}
          wide={wide}
        />
      )}
    </>
  );
}

/** The dark bar floating over the page; on a phone a white bar along the bottom with the total
 * and what was chosen for how many nights (Timo's mobile prototype, VAY-2463). */
function Bar({
  name,
  line,
  total,
  hasAddons,
  href,
  nights,
  wide,
}: {
  name: string;
  line: string | undefined;
  total: string | null;
  hasAddons: boolean;
  href: string;
  nights: number;
  wide: boolean;
}) {
  const t = useTranslations("agency");
  const th = useTranslations("home");
  const tc = useTranslations("common");
  // While the bar is up, other pinned things (the cookie prompt, a toast) sit above it, and the
  // page keeps a focused field clear of it (WCAG 2.4.11), as the checkout summary does.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    // Its height and the 20px it floats above the page's bottom (a phone's sits on it).
    const gap = wide ? 20 : 0;
    const update = () => {
      root.style.setProperty("--fixed-bottom-bar", `${element.offsetHeight + gap}px`);
      root.style.setProperty("scroll-padding-bottom", `${element.offsetHeight + gap}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--fixed-bottom-bar");
      root.style.removeProperty("scroll-padding-bottom");
    };
  }, [wide]);
  const label = hasAddons ? th("roomsProgress.continueToExtras") : tc("continue");
  if (!wide)
    return (
      <section
        ref={bar}
        aria-label={t("yourChoice")}
        data-testid="agency-choice-bar"
        className="fixed inset-x-0 bottom-0 z-50 flex items-center justify-between gap-3 border-t border-gray-200 bg-white px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3.5 text-gray-900 shadow-[0_-6px_18px_rgba(0,0,0,0.06)]"
      >
        <div className="flex min-w-0 flex-col">
          <strong className="truncate text-lg">{total ?? name}</strong>
          <span className="truncate text-[13px] text-gray-500">
            {[line, tc("nights", { count: nights })].filter(Boolean).join(" · ")}
          </span>
        </div>
        <Link
          href={href}
          className="flex min-h-[48px] shrink-0 items-center rounded-full bg-primary-600 px-[22px] text-base font-semibold text-white hover:bg-primary-700"
        >
          {label}
        </Link>
      </section>
    );
  return (
    <section
      ref={bar}
      aria-label={t("yourChoice")}
      data-testid="agency-choice-bar"
      className="fixed inset-x-4 bottom-5 z-50 mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 rounded-[20px] bg-gray-900 px-5 py-3.5 text-white shadow-[0_12px_32px_rgba(0,0,0,0.25)] sm:inset-x-6"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <strong className="text-base">{name}</strong>
        {line && <span className="text-sm text-gray-300">{line}</span>}
      </div>
      <div className="flex items-center gap-4">
        {total && <strong className="text-lg">{total}</strong>}
        <Link
          href={href}
          className="flex min-h-[48px] items-center rounded-full bg-white px-[22px] text-base font-semibold text-gray-900 hover:bg-gray-100"
        >
          {label}
        </Link>
      </div>
    </section>
  );
}
