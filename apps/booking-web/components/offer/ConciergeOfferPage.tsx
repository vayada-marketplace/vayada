"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
// Ready photo sizes when the booking API names them, else next/image as before (VAY-2666).
import Image from "@/components/ReadyImage";
import { useLocale, useTranslations } from "next-intl";
import {
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  ChatBubbleLeftIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExclamationCircleIcon,
  GiftIcon,
} from "@heroicons/react/24/outline";

import { bookingImageSizes } from "@/components/booking/imageSizes";
import { useHotel, useSlug, useStayPath } from "@/contexts/HotelContext";
import { Link } from "@/i18n/navigation";
import {
  fewLeft,
  formatCountdown,
  formatOfferDate,
  formatOfferDay,
  formatOfferMoment,
  formatOfferMoney,
  formatOfferStay,
  instagramChat,
  offerBookSearch,
  offerLayout,
  offerNights,
  offerSearch,
  perkMsLeft,
  roomsWord,
  roomWord,
  type OfferNotice,
} from "@/lib/conciergeOffer";
import { useAmenityName } from "@/lib/roomAmenities";
import type { Hotel } from "@/lib/types";
import {
  getConciergeOffer,
  markConciergeOfferOpened,
  type ConciergeOffer,
  type ConciergeOfferRoom,
} from "@/services/api/conciergeOffer";
import { getReplacementCatalog, type PricingRoom } from "@/services/api/replacementOffers";

type Load =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "failed" }
  | { kind: "ready"; offer: ConciergeOffer; loadedAt: number };
type Content = ReadonlyMap<string, PricingRoom>;

const cx = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");
const EYEBROW = "text-[11px] font-semibold uppercase tracking-[0.14em] text-primary-700";

/**
 * VAY-2543: Concierge's personal offer page (approved offer page v2 board, decision 268 for its
 * gaps): what the guest was sent, checked again live, with one button to book it. The booked
 * state and the perk carried into checkout come with VAY-2545.
 */
export default function ConciergeOfferPage({ token }: { token: string }) {
  const { hotel, loading: hotelLoading, error: hotelError } = useHotel();
  const { slug } = useSlug();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [content, setContent] = useState<Content>(new Map());
  const [attempt, setAttempt] = useState(0);
  const opened = useRef(false);

  useEffect(() => {
    if (!slug) return;
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    getConciergeOffer(slug, token, controller.signal)
      .then((offer) =>
        setLoad(offer ? { kind: "ready", offer, loadedAt: Date.now() } : { kind: "invalid" }),
      )
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      });
    // Photos, size and amenities from the booking page's rooms; the offer works without them.
    getReplacementCatalog(slug, controller.signal)
      .then((catalog) => setContent(new Map(catalog.rooms.map((room) => [room.roomTypeId, room]))))
      .catch(() => undefined);
    return () => controller.abort();
  }, [slug, token, attempt]);

  useEffect(() => {
    if (load.kind !== "ready" || opened.current || !slug) return;
    opened.current = true;
    void markConciergeOfferOpened(slug, token);
  }, [load, slug, token]);

  if (load.kind === "failed" || hotelError)
    return (
      <LoadFailed
        onRetry={() => (hotelError ? window.location.reload() : setAttempt((n) => n + 1))}
      />
    );
  // A link that leads nowhere shows no hotel or guest data (board "Link not valid"); so does a
  // booking page that isn't online.
  if (load.kind === "invalid" || (!hotelLoading && !hotel)) return <InvalidLink />;
  if (load.kind === "loading" || !hotel)
    return (
      <main className="flex min-h-screen items-center justify-center bg-white" aria-busy="true">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-gray-200 border-t-primary-600" />
      </main>
    );
  return (
    <OfferView
      token={token}
      offer={load.offer}
      loadedAt={load.loadedAt}
      hotel={hotel}
      content={content}
    />
  );
}

/** The current time, every `interval` ms while it is set. */
function useNow(interval: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (interval === null) return;
    const id = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(id);
  }, [interval]);
  return now;
}

function OfferView({
  token,
  offer,
  loadedAt,
  hotel,
  content,
}: {
  token: string;
  offer: ConciergeOffer;
  loadedAt: number;
  hotel: Hotel;
  content: Content;
}) {
  const t = useTranslations("offer");
  const amenityName = useAmenityName();
  const locale = useLocale();
  const [chosen, setChosen] = useState<string | null>(null);
  // Ticks only while the perk's time runs on a bookable offer.
  const [ticking, setTicking] = useState(offer.state === "active" && !!offer.perk?.active);
  const now = useNow(ticking ? 1000 : null);
  const perkLeft = perkMsLeft(offer.perk, offer.serverNow, loadedAt, now);
  useEffect(() => {
    if (ticking && perkLeft <= 0) setTicking(false);
  }, [ticking, perkLeft]);
  const perkActive = offer.state === "active" && perkLeft > 0;
  const { lead, others, notices } = offerLayout(offer, chosen, perkActive);
  const leadContent = content.get(lead.roomTypeId);
  const word = roomWord(leadContent?.category);
  const name = offer.guestFirstName;
  const chat = instagramChat(offer.instagramUsername);
  const nights = offerNights(offer.checkIn, offer.checkOut);
  const stay = formatOfferStay(offer.checkIn, offer.checkOut, locale);
  const party = t("party", { adults: offer.adults, children: offer.childAges.length });
  const money = (minor: string) => formatOfferMoney(minor, offer.currency, locale);
  const stayPath = useStayPath();
  const heroButton = useRef<HTMLAnchorElement>(null);
  const bookSearch = offerBookSearch(offer, lead, token);
  const book = bookSearch && stayPath(`/book${bookSearch}`);
  const freeCancel = lead.freeCancellationUntil;
  const heading = useRef<HTMLHeadingElement>(null);
  const choose = useCallback((roomTypeId: string) => {
    setChosen(roomTypeId);
    window.scrollTo({ top: 0, behavior: "smooth" });
    // The room the page now leads with: keyboard and screen reader users land on it.
    heading.current?.focus({ preventScroll: true });
  }, []);

  const topLabel =
    offer.state === "booked" && !offer.bookingPending
      ? t("top.booked")
      : offer.state === "expired"
        ? t("top.expired")
        : name
          ? t("top.forName", { name })
          : t("top.yours");
  const footer = (
    <OfferFooter hotel={hotel} name={name} username={offer.instagramUsername} chat={chat} />
  );
  const seeAll = stayPath(`/?${offerSearch(offer)}`);

  // VAY-2545: the offer gave a booking (board 3, "Booked"): the booked room leads. While its payment
  // or the hotel's answer is still to come, the page says it isn't confirmed yet.
  if (offer.state === "booked" && offer.bookingReference) {
    const reference = offer.bookingReference;
    const facts = `${lead.name} · ${stay} · ${party}.`;
    const pending = offer.bookingPending;
    return (
      <div className="min-h-screen bg-white text-gray-900">
        <TopBar hotel={hotel} label={topLabel} name={name} />
        <main>
          <Hero
            eyebrow={t("hero.booking", { reference })}
            line1={t(pending ? "booked.pendingLine1" : "booked.line1")}
            line2={t(pending ? "booked.pendingLine2" : "booked.line2")}
          >
            <p className="mt-4 text-[17px] leading-relaxed text-gray-700">
              {pending
                ? t("booked.pendingText", { facts })
                : name
                  ? t("booked.textName", { facts, name })
                  : t("booked.text", { facts })}
            </p>
            <div className="mt-6 grid gap-3 md:mx-auto md:max-w-md">
              <ButtonLink href={stayPath(`/booking/${encodeURIComponent(reference)}`)} secondary>
                {t("booked.view")}
              </ButtonLink>
            </div>
          </Hero>
          <Gallery room={lead} content={leadContent} hotel={hotel} />
        </main>
        {footer}
      </div>
    );
  }

  if (offer.state === "expired") {
    const ended = Date.parse(offer.expiresAt) <= Date.parse(offer.serverNow);
    return (
      <div className="min-h-screen bg-white text-gray-900">
        <TopBar hotel={hotel} label={topLabel} name={name} />
        <main>
          <Hero
            eyebrow={
              ended
                ? t("hero.expiredOn", {
                    date: formatOfferDate(offer.expiresAt, locale, hotel.timezone),
                  })
                : t("hero.expired")
            }
            line1={t("expired.line1")}
            line2={name ? t("expired.line2Name", { name }) : t("expired.line2")}
          >
            <p className="mt-4 text-[17px] leading-relaxed text-gray-700">{t("expired.text")}</p>
            <div className="mt-6 grid gap-3 md:mx-auto md:max-w-md">
              {chat && (
                <ButtonLink href={chat} external>
                  {t("expired.askNew")}
                </ButtonLink>
              )}
              <ButtonLink href={seeAll} secondary>
                {t("seeAll")}
              </ButtonLink>
            </div>
            {chat && <p className="mt-4 text-sm text-gray-500">{t("expired.askNote")}</p>}
          </Hero>
          <Gallery room={lead} content={leadContent} hotel={hotel} />
          <Section
            id="request"
            number={1}
            label={t("expired.s1Label")}
            title={t("expired.s1Title", { room: lead.name, dates: stay })}
          >
            <p className="text-[17px] leading-relaxed text-gray-700">{t("expired.s1Text")}</p>
            <dl className="mt-6 divide-y divide-gray-200 border-y border-gray-200">
              <Row term={t("expired.unit", { unit: word })} value={lead.name} />
              <Row
                term={t("expired.dates")}
                value={`${stay} · ${t("nights", { count: nights })}`}
              />
              <Row term={t("expired.guests")} value={party} />
            </dl>
          </Section>
        </main>
        {footer}
      </div>
    );
  }

  if (offer.state === "sold_out") {
    const allWord = roomsWord(offer.rooms.map((room) => content.get(room.roomTypeId)?.category));
    return (
      <div className="min-h-screen bg-white text-gray-900">
        <TopBar hotel={hotel} label={topLabel} name={name} />
        <main>
          <Hero
            eyebrow={t("hero.stay", { dates: stay })}
            line1={t("soldOut.line1", { unit: allWord })}
            line2={name ? t("soldOut.line2Name", { name }) : t("soldOut.line2")}
          >
            <p className="mt-4 text-[17px] leading-relaxed text-gray-700">{t("soldOut.text")}</p>
            <div className="mt-6 grid gap-3 md:mx-auto md:max-w-md">
              {chat && (
                <ButtonLink href={chat} external>
                  {t("soldOut.askOther")}
                </ButtonLink>
              )}
              <ButtonLink href={seeAll} secondary>
                {t("seeAll")}
              </ButtonLink>
            </div>
          </Hero>
        </main>
        {footer}
      </div>
    );
  }

  const total = lead.totalMinor;
  const facts = [stay, party, total && t("hero.inTotal", { total: money(total) })]
    .filter(Boolean)
    .join(" · ");
  const few = fewLeft(lead);
  const sections = [
    { id: "the-room", label: t("s1.label", { unit: word }) },
    { id: "included", label: t("nav.included") },
    { id: "price", label: t("nav.price") },
    ...(freeCancel ? [{ id: "cancellation", label: t("nav.cancellation") }] : []),
  ];
  const bookButton = (ref?: RefObject<HTMLAnchorElement>, small?: boolean) =>
    book && (
      <ButtonLink href={book} buttonRef={ref} small={small} arrow={!small}>
        {t("book")}
      </ButtonLink>
    );

  return (
    <div className="min-h-screen bg-white pb-24 text-gray-900 md:pb-0">
      <TopBar hotel={hotel} label={topLabel} name={name}>
        <nav aria-label={t("nav.label")} className="hidden items-center gap-6 md:flex">
          {sections.map((section) => (
            <a
              key={section.id}
              href={`#${section.id}`}
              className="text-sm text-gray-700 hover:text-gray-900"
            >
              {section.label}
            </a>
          ))}
          {bookButton(undefined, true)}
        </nav>
      </TopBar>
      <main>
        <Hero
          eyebrow={t("hero.validUntil", {
            date: formatOfferDate(offer.expiresAt, locale, hotel.timezone),
          })}
          line1={t("hero.line1", { room: lead.name })}
          line2={name ? t("hero.line2Name", { name }) : t("hero.line2")}
          headingRef={heading}
        >
          <p className="mt-4 text-[17px] text-gray-700">
            {facts}
            {notices.some((notice) => notice.kind === "price_changed") && total && (
              <> {t("hero.was", { was: money(lead.shownTotalMinor) })}</>
            )}
          </p>
          {notices.length > 0 && (
            <div className="mt-4 space-y-2 md:mx-auto md:max-w-xl">
              {notices.map((notice) => (
                <p
                  key={notice.kind}
                  role="status"
                  className="rounded-lg border border-primary-100 bg-primary-50 px-4 py-3 text-left text-[15px] leading-relaxed text-gray-800"
                >
                  <Notice notice={notice} lead={lead} word={word} alone={notices.length === 1} />
                </p>
              ))}
            </div>
          )}
          <div className="mt-6 md:mx-auto md:max-w-xs">{bookButton(heroButton)}</div>
          <Stats room={lead} content={leadContent} nights={nights} />
        </Hero>
        <Gallery room={lead} content={leadContent} hotel={hotel} />

        <Section id="the-room" number={1} label={t("s1.label", { unit: word })} title={lead.name}>
          {leadContent?.description && (
            <p className="whitespace-pre-line text-[17px] leading-relaxed text-gray-700">
              {leadContent.description}
            </p>
          )}
          {!!leadContent?.amenities?.length && (
            <ul className="mt-5 flex flex-wrap gap-2">
              {leadContent.amenities.map((amenity) => (
                <li
                  key={amenity.name}
                  className="rounded-full bg-gray-100 px-3 py-1.5 text-sm text-gray-700"
                >
                  {amenityName(amenity)}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          id="included"
          number={2}
          label={t("s2.label")}
          title={perkActive ? t("s2.titlePerk") : t("s2.titleNoPerk")}
        >
          {perkActive && offer.perk && (
            <>
              <p className="text-[17px] leading-relaxed text-gray-700">{t("s2.intro")}</p>
              <p className="mt-5 inline-flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-800">
                <ClockIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">
                  {t("s2.timer", { perk: offer.perk.label, time: formatCountdown(perkLeft) })}
                </span>
              </p>
            </>
          )}
          <ul className="mt-5 divide-y divide-gray-200 border-y border-gray-200">
            {perkActive && offer.perk && (
              <Perk
                icon={<GiftIcon className="h-4 w-4" />}
                title={offer.perk.label}
                text={t("s2.perkText")}
                highlight
              />
            )}
            {freeCancel && (
              <Perk
                icon={<CheckIcon className="h-4 w-4" />}
                title={t("s2.freeCancel", { date: formatOfferDay(freeCancel, locale) })}
                text={t("s2.freeCancelText")}
              />
            )}
            <Perk
              icon={<CheckIcon className="h-4 w-4" />}
              title={t("s2.direct", { hotel: hotel.name })}
              text={t("s2.directText", { hotel: hotel.name })}
            />
          </ul>
        </Section>

        <Section
          id="price"
          number={3}
          label={t("s3.label")}
          title={t("s3.title", { count: nights })}
          tinted
        >
          <p className="text-[17px] leading-relaxed text-gray-700">{t("s3.intro", { party })}</p>
          <div className="mt-6 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm md:p-6">
            <div className="flex items-start justify-between gap-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-gray-500">
                {lead.name} · {t("nights", { count: nights })}
              </p>
              {perkActive && offer.perk && (
                <span className="hidden max-w-[50%] truncate rounded-full md:inline-block bg-primary-50 px-2.5 py-1 text-xs font-medium text-primary-800">
                  {t("s3.perkIncluded", { perk: offer.perk.label })}
                </span>
              )}
            </div>
            {total ? (
              <p className="mt-3">
                <span className="font-heading text-5xl text-gray-900">{money(total)}</span>{" "}
                <span className="text-sm text-gray-500">{t("s3.total")}</span>
              </p>
            ) : (
              <p className="mt-3 text-[17px] text-gray-700">{t("s3.priceOnBookingPage")}</p>
            )}
            <p className="mt-1 text-sm text-gray-500">{t("s3.taxes")}</p>
            <dl className="mt-4 divide-y divide-gray-200 border-t border-gray-200 text-[15px]">
              <Row
                term={t("s3.checkIn")}
                value={
                  hotel.checkInTime
                    ? t("s3.checkInValue", {
                        day: formatOfferDay(offer.checkIn, locale),
                        time: hotel.checkInTime,
                      })
                    : formatOfferDay(offer.checkIn, locale)
                }
              />
              <Row
                term={t("s3.checkOut")}
                value={
                  hotel.checkOutTime
                    ? t("s3.checkOutValue", {
                        day: formatOfferDay(offer.checkOut, locale),
                        time: hotel.checkOutTime,
                      })
                    : formatOfferDay(offer.checkOut, locale)
                }
              />
              <Row
                term={`${t("nights", { count: nights })}, ${party}`}
                value={total ? money(total) : "–"}
                strong
              />
              {perkActive && offer.perk && (
                <Row
                  term={offer.perk.label}
                  note={t("s3.perkWhen", {
                    time: formatOfferMoment(offer.perk.until, locale, hotel.timezone),
                  })}
                  value={t("s3.included")}
                  positive
                />
              )}
              {total && (
                <Row term={t("s3.totalFor", { party })} value={money(total)} strong total />
              )}
            </dl>
            {few && (
              <p className="mt-4 flex items-center gap-2 text-sm font-medium text-amber-800">
                <ExclamationCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t("s3.fewLeft", { count: few, unit: word })}
              </p>
            )}
          </div>
        </Section>

        {freeCancel && (
          <Section id="cancellation" number={4} label={t("s4.label")} title={t("s4.title")}>
            <p className="text-[17px] leading-relaxed text-gray-700">
              {t("s4.text", { date: formatOfferDay(freeCancel, locale), hotel: hotel.name })}
            </p>
          </Section>
        )}

        {others.length > 0 && (
          <section
            aria-labelledby="offer-others"
            className="border-t border-gray-200 px-5 py-14 md:py-20"
          >
            <div className="mx-auto max-w-5xl">
              <p className={cx(EYEBROW, "text-gray-500")}>{t("others.eyebrow")}</p>
              <h2
                id="offer-others"
                className="mt-3 font-heading text-[32px] leading-tight md:text-4xl"
              >
                {t("others.title", {
                  unit: roomsWord(others.map((room) => content.get(room.roomTypeId)?.category)),
                })}
              </h2>
              <ul className="mt-6 divide-y divide-gray-200 border-y border-gray-200">
                {others.map((room) => (
                  <OtherRoom
                    key={room.roomTypeId}
                    room={room}
                    content={content.get(room.roomTypeId)}
                    total={room.totalMinor && money(room.totalMinor)}
                    onView={() => choose(room.roomTypeId)}
                  />
                ))}
              </ul>
            </div>
          </section>
        )}
      </main>
      {footer}
      {book && (
        <StickyBar
          watch={heroButton}
          total={
            total
              ? `${money(total)} · ${t("nights", { count: nights })}`
              : t("nights", { count: nights })
          }
          perk={perkActive && offer.perk ? offer.perk.label : null}
          left={perkActive ? t("sticky.left", { time: formatCountdown(perkLeft) }) : null}
        >
          {bookButton(undefined, true)}
        </StickyBar>
      )}
    </div>
  );
}

function Notice({
  notice,
  lead,
  word,
  alone,
}: {
  notice: OfferNotice;
  lead: ConciergeOfferRoom;
  word: "villa" | "room";
  /** Without another notice, the perk's says the room and price still stand. */
  alone: boolean;
}) {
  const t = useTranslations("offer");
  const locale = useLocale();
  const { hotel } = useHotel();
  switch (notice.kind) {
    case "room_gone": {
      const few = fewLeft(lead);
      return (
        <>
          {t("notice.roomGone", { gone: notice.gone, room: lead.name })}
          {few && <> {t("notice.fewLeft", { count: few, unit: word })}</>}
        </>
      );
    }
    case "price_changed":
      return <>{t("notice.priceChanged")}</>;
    case "perk_ended":
      return (
        <>
          {t(alone ? "notice.perkEnded" : "notice.perkEndedShort", {
            perk: notice.perk,
            time: formatOfferMoment(notice.until, locale, hotel?.timezone),
            unit: word,
          })}
        </>
      );
  }
}

function TopBar({
  hotel,
  label,
  name,
  children,
}: {
  hotel: Hotel;
  label: string;
  name: string | null;
  children?: ReactNode;
}) {
  const t = useTranslations("offer");
  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-5 md:h-16 md:px-8">
        <div className="min-w-0">
          {name && (
            <p className="hidden text-[10px] font-semibold uppercase tracking-[0.14em] text-gray-500 md:block">
              {t("top.desktopFor", { name })}
            </p>
          )}
          <p className="truncate font-heading text-lg text-gray-900">{hotel.name}</p>
        </div>
        <p
          className={cx(
            "shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] text-gray-500",
            children ? "md:hidden" : "",
          )}
        >
          {label}
        </p>
        {children}
      </div>
    </header>
  );
}

function Hero({
  eyebrow,
  line1,
  line2,
  headingRef,
  children,
}: {
  eyebrow: string;
  line1: string;
  line2: string;
  headingRef?: RefObject<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <section className="px-5 pb-10 pt-10 md:px-8 md:pb-14 md:pt-20 md:text-center">
      <div className="mx-auto max-w-3xl">
        <p className={EYEBROW}>{eyebrow}</p>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mt-4 font-heading text-[40px] leading-[1.08] text-gray-900 outline-none md:text-7xl"
        >
          {line1}
          <br />
          <em className="text-primary-700">{line2}</em>
        </h1>
        {children}
      </div>
    </section>
  );
}

function Stats({
  room,
  content,
  nights,
}: {
  room: ConciergeOfferRoom;
  content: PricingRoom | undefined;
  nights: number;
}) {
  const t = useTranslations("offer");
  const stats = [
    content?.size && {
      value: t("stats.sizeValue", { value: content.size.value }),
      label: t("stats.size"),
    },
    content?.occupancy && {
      value: String(content.occupancy.maxGuests),
      label: t("stats.guests", { count: content.occupancy.maxGuests }),
    },
    content?.bedrooms && {
      value: String(content.bedrooms),
      label: t("stats.bedrooms", { count: content.bedrooms }),
    },
    { value: String(nights), label: t("stats.nights", { count: nights }) },
  ].filter((stat): stat is { value: string; label: string } => !!stat);
  return (
    <dl
      aria-label={room.name}
      className="mx-auto mt-8 grid max-w-xl border-t border-gray-200 pt-6"
      style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}
    >
      {stats.map((stat) => (
        <div key={stat.label} className="flex flex-col-reverse items-center text-center">
          <dt className="mt-1 text-xs text-gray-500">{stat.label}</dt>
          <dd className="font-heading text-3xl text-gray-900">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Gallery({
  room,
  content,
  hotel,
}: {
  room: ConciergeOfferRoom;
  content: PricingRoom | undefined;
  hotel: Hotel;
}) {
  const t = useTranslations("offer");
  const photos = content?.images?.length
    ? content.images
    : hotel.heroImage
      ? [{ url: hotel.heroImage, alt: null }]
      : [];
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [room.roomTypeId]);
  if (!photos.length) return null;
  const photo = photos[Math.min(index, photos.length - 1)]!;
  const step = (by: number) =>
    setIndex((current) => (current + by + photos.length) % photos.length);
  return (
    <figure className="relative h-[300px] w-full overflow-hidden bg-gray-100 md:h-[560px]">
      <Image
        src={photo.url}
        alt={photo.alt ?? room.name}
        fill
        className="object-cover"
        sizes={bookingImageSizes.hero}
      />
      <figcaption className="absolute bottom-4 left-5 right-24 truncate text-sm text-white drop-shadow md:left-8">
        {photo.alt ?? room.name}
      </figcaption>
      {photos.length > 1 && (
        <div className="absolute bottom-3 right-4 flex items-center gap-2 md:right-8">
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label={t("gallery.previous")}
            className="rounded-full bg-black/45 p-1.5 text-white hover:bg-black/60"
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </button>
          <span className="rounded-full bg-black/45 px-2.5 py-1 text-xs font-semibold tabular-nums text-white">
            {t("gallery.count", {
              index: Math.min(index, photos.length - 1) + 1,
              count: photos.length,
            })}
          </span>
          <button
            type="button"
            onClick={() => step(1)}
            aria-label={t("gallery.next")}
            className="rounded-full bg-black/45 p-1.5 text-white hover:bg-black/60"
          >
            <ChevronRightIcon className="h-4 w-4" />
          </button>
        </div>
      )}
    </figure>
  );
}

function Section({
  id,
  number,
  label,
  title,
  tinted,
  children,
}: {
  id: string;
  number: number;
  label: string;
  title: string;
  tinted?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cx(
        "scroll-mt-20 border-t border-gray-200 px-5 py-14 md:px-8 md:py-20",
        tinted && "bg-gray-50",
      )}
    >
      <div className="mx-auto grid max-w-5xl gap-5 md:grid-cols-2 md:gap-16">
        <div>
          <p className={EYEBROW}>
            {String(number).padStart(2, "0")} / {label}
          </p>
          <h2
            id={`${id}-title`}
            className="mt-4 font-heading text-[32px] leading-tight text-gray-900 md:text-4xl"
          >
            {title}
          </h2>
        </div>
        <div className="md:pt-10">{children}</div>
      </div>
    </section>
  );
}

function Perk({
  icon,
  title,
  text,
  highlight,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  highlight?: boolean;
}) {
  return (
    <li className="flex gap-3 py-4">
      <span
        aria-hidden="true"
        className={cx(
          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
          highlight ? "bg-primary-700 text-white" : "text-green-700",
        )}
      >
        {icon}
      </span>
      <span>
        <span className="block font-semibold text-gray-900">{title}</span>
        <span className="mt-0.5 block text-sm text-gray-500">{text}</span>
      </span>
    </li>
  );
}

function Row({
  term,
  value,
  note,
  strong,
  total,
  positive,
}: {
  term: string;
  value: string;
  note?: string;
  strong?: boolean;
  total?: boolean;
  positive?: boolean;
}) {
  return (
    <div
      className={cx(
        "flex items-start justify-between gap-4 py-3",
        total && "border-t-2 border-gray-900",
      )}
    >
      <dt className={cx("min-w-0", total ? "font-semibold text-gray-900" : "text-gray-700")}>
        {term}
        {note && <span className="mt-0.5 block text-xs text-gray-500">{note}</span>}
      </dt>
      <dd
        className={cx(
          "shrink-0 text-right",
          strong && "font-semibold text-gray-900",
          total && "text-lg",
          positive && "font-semibold text-green-700",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function OtherRoom({
  room,
  content,
  total,
  onView,
}: {
  room: ConciergeOfferRoom;
  content: PricingRoom | undefined;
  total: string | null;
  onView: () => void;
}) {
  const t = useTranslations("offer");
  const amenityName = useAmenityName();
  const photo = content?.images?.[0];
  const facts = [
    content?.size && t("stats.sizeValue", { value: content.size.value }),
    content?.amenities?.[0] && amenityName(content.amenities[0]),
    content?.occupancy && t("others.upTo", { count: content.occupancy.maxGuests }),
  ].filter(Boolean);
  return (
    <li className="flex items-center gap-4 py-4">
      <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-gray-100 md:h-20 md:w-28">
        {photo && (
          <Image
            src={photo.url}
            alt={photo.alt ?? room.name}
            fill
            className="object-cover"
            sizes="112px"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-heading text-xl text-gray-900">{room.name}</p>
        {facts.length > 0 && <p className="mt-0.5 text-sm text-gray-500">{facts.join(" · ")}</p>}
        {total && (
          <p className="mt-0.5 text-sm font-semibold text-gray-900">
            {t("others.total", { total })}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={onView}
        aria-label={t("others.viewRoom", { room: room.name })}
        className="shrink-0 rounded-full border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-900 hover:border-gray-400"
      >
        {t("others.view")}
      </button>
    </li>
  );
}

function OfferFooter({
  hotel,
  name,
  username,
  chat,
}: {
  hotel: Hotel;
  name: string | null;
  username: string | null;
  chat: string | null;
}) {
  const t = useTranslations("offer");
  return (
    <footer className="border-t border-gray-200 bg-gray-50 px-5 py-10 md:px-8 md:py-14">
      <div className="mx-auto max-w-5xl">
        <p className="font-heading text-2xl text-gray-900">{t("footer.questions")}</p>
        {chat && username && (
          <a
            href={chat}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-2 text-[15px] font-semibold text-primary-800 hover:underline"
          >
            <ChatBubbleLeftIcon className="h-4 w-4" aria-hidden="true" />
            {t("footer.instagram", { username })}
          </a>
        )}
        <p className="mt-4 text-sm text-gray-500">
          {name
            ? t("footer.preparedName", { name, hotel: hotel.name })
            : t("footer.prepared", { hotel: hotel.name })}
        </p>
      </div>
    </footer>
  );
}

function ButtonLink({
  href,
  children,
  secondary,
  external,
  small,
  arrow = !secondary,
  buttonRef,
}: {
  href: string;
  children: ReactNode;
  secondary?: boolean;
  external?: boolean;
  small?: boolean;
  arrow?: boolean;
  buttonRef?: RefObject<HTMLAnchorElement>;
}) {
  const className = cx(
    "inline-flex w-full items-center justify-center gap-2 rounded-full font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2",
    small ? "px-4 py-2 text-sm md:w-auto" : "px-6 py-3.5 text-[17px]",
    secondary
      ? "border border-gray-300 bg-white text-gray-900 hover:border-gray-400"
      : "bg-primary-700 text-white hover:bg-primary-800",
  );
  const content = (
    <>
      {children}
      {arrow && <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />}
    </>
  );
  // The hotel's Instagram chat opens outside the page, without the link's secret as referrer.
  if (external)
    return (
      <a
        ref={buttonRef}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {content}
      </a>
    );
  return (
    <Link ref={buttonRef} href={href} className={className}>
      {content}
    </Link>
  );
}

/** On phones, once the hero's button scrolled away: the price, the perk's time and the button. */
function StickyBar({
  watch,
  total,
  perk,
  left,
  children,
}: {
  watch: RefObject<HTMLAnchorElement>;
  total: string;
  perk: string | null;
  left: string | null;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const target = watch.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setShown(!entry!.isIntersecting && entry!.boundingClientRect.top < 0),
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [watch]);
  if (!shown) return null;
  return (
    <div
      data-testid="offer-sticky-bar"
      className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t border-gray-200 bg-white px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.06)] md:hidden"
    >
      <div className="min-w-0">
        <p className="truncate text-[15px] font-semibold text-gray-900">{total}</p>
        {perk && left && (
          // Only the perk's name gives way on a narrow phone; the time left always shows.
          <p className="flex min-w-0 text-xs font-medium text-amber-800">
            <span className="truncate">{perk}</span>
            <span data-testid="offer-countdown" className="shrink-0 whitespace-nowrap tabular-nums">
              &nbsp;· {left}
            </span>
          </p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function InvalidLink() {
  const t = useTranslations("offer");
  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-50 px-6">
      <div className="max-w-sm text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-stone-200/70 text-stone-600">
          <ArrowTopRightOnSquareIcon className="h-6 w-6" aria-hidden="true" />
        </span>
        <h1 className="mt-6 text-2xl font-bold text-gray-900">{t("invalid.title")}</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-gray-600">{t("invalid.text")}</p>
      </div>
    </main>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("offer");
  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-50 px-6">
      <div role="alert" className="max-w-sm text-center">
        <h1 className="text-2xl font-bold text-gray-900">{t("failed.title")}</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-gray-600">{t("failed.text")}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-6 rounded-full bg-gray-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-gray-800"
        >
          {t("failed.retry")}
        </button>
      </div>
    </main>
  );
}
