"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Modal from "@/components/Modal";
import { formatCurrency } from "@/lib/formatCurrency";
import {
  PmsManualBookingServiceError,
  type PmsManualBookingCreateInput,
  type PmsManualBookingCreateResult,
  type PmsManualBookingPreviewInput,
  type PmsManualBookingPreviewResult,
} from "@/services/api/pmsManualBookingClient";
import { CalendarRoom, CalendarRoomType, calendarService } from "@/services/calendar";
import type { BookingAddon } from "@/services/bookings";
import {
  addonHasQuantity,
  addonMaxQuantity,
  addonSelection,
  isTransfer,
  partyOf,
  type AddonChoice,
  type AddonLine,
} from "@/lib/manualBookingAddons";
import { useTranslation } from "@/lib/i18n";
import CountryPicker, { NATIONALITY_PICKER_OPTIONS } from "@/components/CountryPicker";
import PhoneNumberInput, { phoneCountryOrEmpty, phoneToE164 } from "@/components/PhoneNumberInput";
import GuestCards, {
  EMPTY_GUEST,
  guestMissingName,
  guestNamed,
  guestSlots,
  type GuestDraft,
} from "@/components/calendar/GuestCards";

// prettier-ignore
const SOURCES = [["call", "calendar.targetManualBooking.sourceCall"], ["email", "calendar.targetManualBooking.sourceEmail"], ["whatsapp", "calendar.targetManualBooking.sourceWhatsApp"], ["walk_in", "calendar.targetManualBooking.sourceWalkIn"], ["social_media", "calendar.targetManualBooking.sourceSocialMedia"], ["other", "calendar.targetManualBooking.sourceOther"]] as const;
// prettier-ignore
const METHODS = [["pay_at_property", "calendar.targetManualBooking.methodPayAtProperty"], ["bank_transfer", "calendar.targetManualBooking.methodBankTransfer"], ["manual_card", "calendar.targetManualBooking.methodManualCard"], ["cash", "calendar.targetManualBooking.methodCash"], ["other", "calendar.targetManualBooking.methodOther"]] as const;
const PREVIEW_DEBOUNCE_MS = 250;
const PREVIEW_LOADING_DELAY_MS = 1_000;

type Translate = (key: string, params?: Record<string, string | number>) => string;

// prettier-ignore
type Props = { roomTypes: CalendarRoomType[]; rooms: CalendarRoom[]; onSubmit: (input: PmsManualBookingCreateInput) => Promise<PmsManualBookingCreateResult>; onClose: () => void; initialRoomId?: string; initialCheckIn?: string; initialCheckOut?: string; canRecordPaidPayment?: boolean; /** VAY-2661: false when this member may not read the hotel profile; then no default country is asked. */ canReadPropertyProfile?: boolean; };
type StayDraft = {
  key: number;
  roomId: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  /** One entry per child, as typed; offers price children by age at check-in. */
  childAges: string[];
  ratePlanId: string;
  nightlyRate: string;
};

// prettier-ignore
const inputClass = "min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:bg-gray-50 disabled:text-gray-500", labelClass = "block space-y-1.5 text-[13px] font-medium text-gray-700";

// prettier-ignore
function addDay(value: string): string { if (!value) return ""; const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); }

function childAge(value: string): number | null {
  const parsed = Number(value);
  return value.trim() && Number.isInteger(parsed) && parsed >= 0 && parsed <= 17 ? parsed : null;
}

/** The ages a stay sends: an offer prices children by age, so it waits (undefined) for all of them;
 * a custom rate keeps them as a stay fact once all are entered, else goes without (null). */
function stayChildAges(stay: StayDraft): number[] | null | undefined {
  const ages = stay.childAges.map(childAge);
  if (ages.length === stay.children && ages.every((age) => age !== null)) return ages as number[];
  const mistyped = stay.childAges.some((age) => age.trim() && childAge(age) === null);
  return stay.ratePlanId === "custom" && !mistyped ? null : undefined;
}

function amount(value: string): string | null {
  const parsed = Number(value);
  return value.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed.toFixed(2) : null;
}

// Flexible first, then Non-refundable, then any other configured plan; Custom only when none exist.
function defaultRatePlanId(type: CalendarRoomType | undefined): string {
  const plans = type?.ratePlans ?? [];
  const plan =
    plans.find((item) => item.rateType === "flexible") ??
    plans.find((item) => item.rateType === "non_refundable") ??
    plans[0];
  return plan?.id ?? "custom";
}

/** A stay's average night, rounded to the currency's own decimals (no "¥3,333.33"). */
function perNight(totalDecimal: string, nights: number, currency: string): string {
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return (Number(totalDecimal) / nights).toFixed(digits);
}

// Server amounts are exact decimals: keep cents when present (a 150.50 custom rate is not €151).
function money(amountDecimal: string, currency: string): string {
  const amount = Number(amountDecimal);
  return formatCurrency(amount, currency, Number.isInteger(amount) ? 0 : 2);
}

function stayDefaults(
  key: number,
  roomId: string,
  checkIn: string,
  checkOut: string,
  roomTypes: CalendarRoomType[],
  rooms: CalendarRoom[],
): StayDraft {
  const room = rooms.find((item) => item.id === roomId),
    type = roomTypes.find((item) => item.id === room?.roomTypeId);
  return {
    key,
    roomId,
    checkIn,
    checkOut,
    adults: 1,
    children: 0,
    childAges: [],
    ratePlanId: defaultRatePlanId(type),
    nightlyRate: "",
  };
}

function overlaps(left: StayDraft, right: StayDraft) {
  return (
    left.roomId === right.roomId && left.checkIn < right.checkOut && right.checkIn < left.checkOut
  );
}

// prettier-ignore
function errorDetails(error: unknown, fallback: string, stays: StayDraft[]) { const message = error instanceof Error ? error.message : fallback; if (!(error instanceof PmsManualBookingServiceError) || !error.stayPosition) return { message }; const stay = stays[error.stayPosition - 1], field = error.code === "invalid_dates" ? "checkIn" : error.field === "stays" ? "adults" : error.field === "currency" ? "nightlyRate" : error.field; return { message, stay: stay ? { key: stay.key, field: field ?? "roomId", message } : undefined }; }

function previewErrorDetails(
  error: unknown,
  stays: StayDraft[],
  t: Translate,
): {
  message: string;
  retryable: boolean;
  stay?: { key: number; field: string; message: string };
} {
  if (error instanceof PmsManualBookingServiceError && error.code === "pricing_not_published")
    return { message: t("calendar.targetManualBooking.pricingNotPublished"), retryable: false };
  if (
    error instanceof PmsManualBookingServiceError &&
    ["rate_not_found", "rate_plan_not_found", "inactive_rate_plan", "rate_restricted"].includes(
      error.code,
    )
  ) {
    const stay = stays[error.stayPosition ? error.stayPosition - 1 : 0];
    const range = stay
      ? `${stay.checkIn} – ${stay.checkOut}`
      : t("calendar.targetManualBooking.selectedDates");
    return {
      message: t(
        error.code === "rate_restricted"
          ? "calendar.targetManualBooking.rateRestricted"
          : "calendar.targetManualBooking.noRateFound",
        { range },
      ),
      retryable: false,
    };
  }
  const fallback = t("calendar.targetManualBooking.previewFailure");
  const detail = errorDetails(error, fallback, stays);
  return detail.stay ? { ...detail, retryable: false } : { message: fallback, retryable: true };
}

export default function TargetManualBookingModal({
  roomTypes,
  rooms,
  onSubmit,
  onClose,
  initialRoomId,
  initialCheckIn = "",
  initialCheckOut = "",
  canRecordPaidPayment: suppliedPaidCapability,
  canReadPropertyProfile = true,
}: Props) {
  const { t, locale } = useTranslation();
  const firstRoom = rooms.find((room) => room.id === initialRoomId) ?? rooms[0];
  // prettier-ignore
  const [stays, setStays] = useState(() => [stayDefaults(1, firstRoom?.id ?? "", initialCheckIn, initialCheckOut, roomTypes, rooms)]), [addons, setAddons] = useState<BookingAddon[]>([]), [addonChoices, setAddonChoices] = useState<Record<string, AddonChoice>>({}), [addonState, setAddonState] = useState<"loading" | "ready" | "error">("loading"), [firstName, setFirstName] = useState(""), [lastName, setLastName] = useState(""), [email, setEmail] = useState(""), [phone, setPhone] = useState(""), [countryCode, setCountryCode] = useState(""), [source, setSource] = useState<PmsManualBookingCreateInput["directSource"]>("call"), [method, setMethod] = useState<PmsManualBookingCreateInput["payment"]["expectedMethod"]>("pay_at_property"), [settlement, setSettlement] = useState<"paid" | "unpaid">("unpaid"), [specialRequests, setSpecialRequests] = useState(""), [privateNote, setPrivateNote] = useState(""), [previewEvidence, setPreviewEvidence] = useState<{ key: string; result: PmsManualBookingPreviewResult } | null>(null), [previewState, setPreviewState] = useState<"idle" | "loading" | "error">("idle"), [message, setMessage] = useState(""), [stayError, setStayError] = useState<{ key: number; field: string; message: string } | null>(null), [submitting, setSubmitting] = useState(false), [retryLocked, setRetryLocked] = useState(false), [focusTarget, setFocusTarget] = useState<string | null>(null), [canRecordPaidPayment, setCanRecordPaidPayment] = useState(suppliedPaidCapability ?? false);
  const [phoneCountry, setPhoneCountry] = useState("");
  const [propertyCountry, setPropertyCountry] = useState("");
  const nationalityId = useId();
  // Kept by card while a room's count drops, so raising it again brings the names back.
  const [guestDrafts, setGuestDrafts] = useState<Record<string, GuestDraft>>({});
  const [guestFocus, setGuestFocus] = useState<{
    id: string;
    field: "firstName" | "lastName";
  } | null>(null);
  const [capacityBlocked, setCapacityBlocked] = useState(false);
  const [showPreviewSpinner, setShowPreviewSpinner] = useState(false);
  const [previewMessage, setPreviewMessage] = useState("");
  const [previewCanRetry, setPreviewCanRetry] = useState(false);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [pricingNotice, setPricingNotice] = useState("");
  const attempt = useRef<PmsManualBookingCreateInput | null>(null);
  const attemptLocked = useRef(false);
  const nextKey = useRef(2),
    controls = useRef(new Map<string, HTMLElement>());

  // prettier-ignore
  useEffect(() => { if (suppliedPaidCapability !== undefined) return setCanRecordPaidPayment(suppliedPaidCapability); void calendarService.getManualBookingCapabilities().then((capability) => setCanRecordPaidPayment(capability.canRecordPaidPayment)); }, [suppliedPaidCapability]);

  // Default the phone country code to the property's country (VAY-647 §4). Without the profile keys there
  // is no default, as after a failed read, and nothing is asked (VAY-2661).
  useEffect(() => {
    if (!canReadPropertyProfile) return;
    let active = true;
    calendarService.getPropertyCountry().then(
      (code) => {
        if (!active) return;
        setPhoneCountry((current) => current || phoneCountryOrEmpty(code));
        // Listed first in the country pickers (VAY-2417).
        setPropertyCountry(code?.trim().toUpperCase() ?? "");
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [canReadPropertyProfile]);

  useEffect(() => {
    if (!focusTarget) return;
    controls.current.get(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  // prettier-ignore
  useEffect(() => { let active = true; calendarService.listAvailableAddons(firstRoom?.id ?? "").then((items) => { if (active) { setAddons(items); setAddonState("ready"); } }, () => { if (active) setAddonState("error"); }); return () => { active = false; }; }, [firstRoom?.id]);

  const conflicts = useMemo(() => {
    const positions = new Set<number>();
    stays.forEach((stay, index) =>
      stays.slice(index + 1).forEach((other, offset) => {
        if (overlaps(stay, other)) {
          positions.add(index);
          positions.add(index + offset + 1);
        }
      }),
    );
    return positions;
  }, [stays]);

  const previewInput = useMemo<PmsManualBookingPreviewInput | null>(() => {
    const mapped = stays.map((stay, index) => {
      const room = rooms.find((item) => item.id === stay.roomId),
        roomType = roomTypes.find((item) => item.id === room?.roomTypeId),
        override = amount(stay.nightlyRate);
      if (
        !roomType ||
        !stay.roomId ||
        !stay.checkIn ||
        stay.checkOut <= stay.checkIn ||
        stay.adults < 1 ||
        stay.children < 0 ||
        stay.adults + stay.children > roomType.maxOccupancy ||
        conflicts.has(index) ||
        (stay.ratePlanId === "custom" && override === null)
      )
        return null;
      const ages = stayChildAges(stay);
      if (ages === undefined) return null;
      // Only a custom rate sets the nightly amount; offers take the published price. A room
      // type without a currency sends none: the server prices it in the property currency.
      const money =
        stay.ratePlanId === "custom" && override
          ? {
              amountDecimal: override,
              ...(roomType.currency ? { currency: roomType.currency } : {}),
            }
          : null;
      return {
        position: index + 1,
        roomId: stay.roomId,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        adults: stay.adults,
        children: stay.children,
        ...(ages?.length ? { childAgesAtCheckIn: ages } : {}),
        ratePlanId: stay.ratePlanId === "custom" ? null : stay.ratePlanId,
        pricing:
          stay.ratePlanId === "custom"
            ? { kind: "custom" as const, nightlyAmount: money! }
            : { kind: "rate_plan" as const, manualOverride: money },
      };
    });
    // prettier-ignore
    return mapped.some((stay) => !stay) ? null : { stays: mapped as PmsManualBookingPreviewInput["stays"], addOns: addons.flatMap((addon) => addonSelection(addon, addonChoices[addon.id], stays) ?? []) };
  }, [addonChoices, addons, conflicts, roomTypes, rooms, stays]);
  const previewKey = previewInput ? JSON.stringify(previewInput) : null;
  const preview = previewEvidence?.key === previewKey ? previewEvidence.result : null;
  // Capacity is the busiest night: everyone named fits on the night the most rooms are booked, so a
  // second room for the same nights adds its places and a room move does not (VAY-2365/2366).
  const stayCapacity = (stay: StayDraft) =>
    roomTypes.find((type) => type.id === rooms.find((room) => room.id === stay.roomId)?.roomTypeId)
      ?.maxOccupancy ?? 0;
  const nights = new Set<string>();
  for (const stay of stays)
    for (let date = stay.checkIn; date && date < stay.checkOut; date = addDay(date))
      nights.add(date);
  const guestCapacity = nights.size
    ? Math.max(
        ...Array.from(nights, (date) =>
          stays
            .filter((stay) => stay.checkIn <= date && date < stay.checkOut)
            .reduce((sum, stay) => sum + stayCapacity(stay), 0),
        ),
      )
    : stays.reduce((sum, stay) => sum + stayCapacity(stay), 0);
  const guestCards = guestSlots(stays);
  const namedGuests = guestCards.filter((slot) => guestNamed(guestDrafts[slot.id]));
  const overCapacity = guestCapacity > 0 && namedGuests.length + 1 > guestCapacity;
  const customRatePending = stays.some(
    (stay) => stay.ratePlanId === "custom" && amount(stay.nightlyRate) === null,
  );
  const childAgesPending = stays.some((stay) => stayChildAges(stay) === undefined);
  const phoneCountryName = NATIONALITY_PICKER_OPTIONS.find(
    (option) => option.code === phoneCountry,
  )?.name;

  useEffect(() => {
    if (!previewInput) {
      setPreviewEvidence(null);
      setPreviewState("idle");
      setShowPreviewSpinner(false);
      setPreviewMessage("");
      setPreviewCanRetry(false);
      return;
    }
    let active = true;
    setPreviewEvidence(null);
    setStayError(null);
    setPreviewState("loading");
    setShowPreviewSpinner(false);
    setPreviewMessage("");
    setPreviewCanRetry(false);
    const loadingTimeout = globalThis.setTimeout(
      () => active && setShowPreviewSpinner(true),
      PREVIEW_LOADING_DELAY_MS,
    );
    const timeout = globalThis.setTimeout(() => {
      void calendarService.previewManualBooking(previewInput).then(
        (result) => {
          if (!active) return;
          globalThis.clearTimeout(loadingTimeout);
          setPreviewEvidence({ key: previewKey!, result });
          setPreviewState("idle");
          setShowPreviewSpinner(false);
          setMessage("");
        },
        (error: unknown) => {
          if (!active) return;
          globalThis.clearTimeout(loadingTimeout);
          const detail = previewErrorDetails(error, stays, t);
          setPreviewEvidence(null);
          setPreviewState("error");
          setShowPreviewSpinner(false);
          setStayError(detail.stay ?? null);
          setPreviewMessage(detail.stay ? "" : detail.message);
          setPreviewCanRetry(detail.retryable);
          if (detail.stay) setFocusTarget(`${detail.stay.key}:${detail.stay.field}`);
        },
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      globalThis.clearTimeout(timeout);
      globalThis.clearTimeout(loadingTimeout);
    };
  }, [previewInput, previewKey, previewRetry, stays, t]);

  function updateStay(index: number, patch: Partial<StayDraft>) {
    setPreviewEvidence(null);
    setStays((current) =>
      current.map((stay, position) => (position === index ? { ...stay, ...patch } : stay)),
    );
  }
  function setGuests(index: number, kind: "adults" | "children", value: number) {
    const stay = stays[index]!;
    updateStay(
      index,
      kind === "adults"
        ? { adults: value }
        : {
            children: value,
            childAges: Array.from({ length: value }, (_, child) => stay.childAges[child] ?? ""),
          },
    );
  }
  function changeRoom(index: number, roomId: string) {
    const room = rooms.find((item) => item.id === roomId),
      roomType = roomTypes.find((item) => item.id === room?.roomTypeId);
    updateStay(index, { roomId, ratePlanId: defaultRatePlanId(roomType), nightlyRate: "" });
  }
  function addStay() {
    if (stays.length >= 20) return;
    const reference = stays[0]!,
      room = rooms.find((item) => !stays.some((stay) => stay.roomId === item.id)) ?? rooms[0],
      key = nextKey.current++;
    setStays((current) => [
      ...current,
      stayDefaults(key, room?.id ?? "", reference.checkIn, reference.checkOut, roomTypes, rooms),
    ]);
    setPreviewEvidence(null);
    setFocusTarget(`${key}:roomId`);
  }
  function removeStay(index: number) {
    if (stays.length === 1) return;
    const focus = stays[index === 0 ? 1 : index - 1]!.key;
    setStays((current) => current.filter((_, position) => position !== index));
    setPreviewEvidence(null);
    setFocusTarget(`${focus}:roomId`);
  }
  const party = partyOf(stays);
  /** How an extra's amount follows the party, e.g. "2 guests × 3 nights" (VAY-2417). */
  function addonDetail(addon: BookingAddon, line: AddonLine): string[] {
    // prettier-ignore
    const guests = (count: number) => count === 1 ? t("calendar.targetManualBooking.addonGuestOne") : t("calendar.targetManualBooking.addonGuests", { count }),
      nights = (count: number) => count === 1 ? t("calendar.targetManualBooking.addonNightOne") : t("calendar.targetManualBooking.addonNights", { count }),
      trips = (count: number) => count === 1 ? t("calendar.targetManualBooking.addonTripOne") : t("calendar.targetManualBooking.addonTrips", { count }),
      vehicles = (count: number) => count === 1 ? t("calendar.targetManualBooking.addonVehicleOne") : t("calendar.targetManualBooking.addonVehicles", { count });
    const units = line.serviceUnits.length;
    const counts = line.serviceUnits.map((unit) => unit.guestCount ?? 0);
    const per = isTransfer(addon) ? trips(units) : addon.perNight ? nights(units) : null;
    if (addon.perPerson)
      return counts.every((count) => count === counts[0])
        ? [guests(counts[0]!), ...(per ? [per] : [])]
        : [
            addon.perNight
              ? t("calendar.targetManualBooking.addonGuestNights", {
                  count: counts.reduce((sum, count) => sum + count, 0),
                })
              : guests(counts.reduce((sum, count) => sum + count, 0)),
          ];
    const amount = addonHasQuantity(addon)
      ? line.packageCount > 1
        ? String(line.packageCount)
        : null
      : vehicles(line.packageCount);
    return [amount, per].filter((part): part is string => Boolean(part));
  }
  // aria-disabled, not disabled: a button that disables itself at the limit would drop focus.
  function stepButton(addon: BookingAddon, next: AddonChoice, more: boolean, atLimit: boolean) {
    return (
      <button
        type="button"
        aria-label={
          more
            ? t("calendar.targetManualBooking.addonMore", { addon: addon.name })
            : t("calendar.targetManualBooking.addonFewer", { addon: addon.name })
        }
        aria-disabled={atLimit}
        onClick={() => !atLimit && chooseAddon(addon.id, next)}
        className="size-11 rounded-lg border border-gray-300 text-base aria-disabled:opacity-40"
      >
        {more ? "+" : "−"}
      </button>
    );
  }
  function chooseAddon(addonId: string, choice: AddonChoice | null) {
    setPreviewEvidence(null);
    setAddonChoices((current) => {
      const next = { ...current };
      if (choice) next[addonId] = choice;
      else delete next[addonId];
      return next;
    });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    setPricingNotice("");
    setStayError(null);
    const retry = retryLocked && attempt.current;
    const phoneE164 = phoneToE164(phoneCountry, phone);
    const isoCountry = countryCode.trim().toUpperCase();
    if (!retry && phoneE164 === null)
      return setMessage(t("calendar.targetManualBooking.phoneInvalid"));
    if (!retry && isoCountry && !/^[A-Z]{2}$/.test(isoCountry))
      return setMessage(t("calendar.targetManualBooking.countryValidation"));
    // Shown by the form while it lasts, so removing a guest or adding a room clears it.
    if (!retry && overCapacity) return setCapacityBlocked(true);
    // A started card needs both names (the guest record requires them), or clearing (VAY-2417).
    const startedGuest = guestCards.find((slot) => guestMissingName(guestDrafts[slot.id]));
    if (!retry && startedGuest) {
      setGuestFocus({
        id: startedGuest.id,
        field: guestMissingName(guestDrafts[startedGuest.id])!,
      });
      return setMessage(
        t("calendar.targetManualBooking.guestIncomplete", { number: startedGuest.number }),
      );
    }
    if (!retry && (!previewInput || !preview || previewState !== "idle"))
      return setMessage(t("calendar.targetManualBooking.waitForPreview"));
    if (!retry && settlement === "paid" && !canRecordPaidPayment)
      return setMessage(t("calendar.targetManualBooking.paidPermissionRequired"));
    // prettier-ignore
    attempt.current ??= { commandId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), ...previewInput!, guest: { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), phoneE164: phoneE164 || null, countryCode: isoCountry || null, specialRequests: specialRequests.trim() || null }, ...(preview?.pricingRevision ? { expectedPricingRevision: preview.pricingRevision } : {}), ...(namedGuests.length ? { additionalGuests: namedGuests.map(({ id }) => ({ firstName: guestDrafts[id]!.firstName.trim(), lastName: guestDrafts[id]!.lastName.trim(), email: null, phoneE164: null, countryCode: guestDrafts[id]!.countryCode || null })) } : {}), privateNote: privateNote.trim() || null, directSource: source, payment: { expectedMethod: method, settlement: settlement === "paid" ? { status: "paid", reference: null } : { status: "unpaid" } } };
    attemptLocked.current = true;
    setRetryLocked(true);
    setSubmitting(true);
    try {
      await onSubmit(attempt.current);
    } catch (error) {
      const ambiguous =
        !(error instanceof PmsManualBookingServiceError) || error.category === "unavailable";
      if (!ambiguous) {
        attempt.current = null;
        attemptLocked.current = false;
        setRetryLocked(false);
      }
      // Prices were republished after this preview: show the new total before saving again.
      // Kept apart from `message`, which a successful re-price clears.
      if (error instanceof PmsManualBookingServiceError && error.code === "pricing_changed") {
        setPricingNotice(t("calendar.targetManualBooking.pricingChanged"));
        setPreviewRetry((value) => value + 1);
        return;
      }
      // The rooms changed under the form (e.g. a room type's limit): same rule as above.
      if (error instanceof PmsManualBookingServiceError && error.code === "guests_over_capacity") {
        setMessage(t("calendar.targetManualBooking.guestsOverCapacityServer"));
        return;
      }
      const detail = errorDetails(error, t("calendar.targetManualBooking.createFailure"), stays);
      setStayError(detail.stay ?? null);
      if (detail.stay) setFocusTarget(`${detail.stay.key}:${detail.stay.field}`);
      else
        setMessage(
          ambiguous
            ? t("calendar.targetManualBooking.safeRetry", { message: detail.message })
            : detail.message,
        );
    } finally {
      setSubmitting(false);
    }
  }

  const previewTotal = preview ? (
    t("calendar.targetManualBooking.total", {
      amount: money(preview.grandTotal.amountDecimal, preview.currency),
    })
  ) : previewState === "loading" ? (
    <span className="inline-flex items-center gap-2">
      {showPreviewSpinner ? (
        <span
          aria-hidden="true"
          data-pricing-spinner
          className="size-4 animate-spin rounded-full border-2 border-gray-300 border-t-primary-600"
        />
      ) : null}
      {t("calendar.targetManualBooking.calculatingTotal")}
    </span>
  ) : customRatePending ? (
    t("calendar.targetManualBooking.enterCustomRateForTotal")
  ) : childAgesPending ? (
    t("calendar.targetManualBooking.enterChildAgesForTotal")
  ) : (
    t("calendar.targetManualBooking.selectStayForTotal")
  );
  const locked = submitting || retryLocked;
  // prettier-ignore
  const guestCounts = (adults: number, children: number) => [adults === 1 ? t("calendar.targetManualBooking.adultOne") : t("calendar.targetManualBooking.adults", { count: adults }), ...(children > 0 ? [children === 1 ? t("calendar.targetManualBooking.childOne") : t("calendar.targetManualBooking.children", { count: children })] : [])].join(" · ");
  const day = (iso: string) =>
    iso
      ? new Date(`${iso}T00:00:00`).toLocaleDateString(locale, {
          weekday: "short",
          day: "numeric",
          month: "short",
        })
      : "—";
  const leadReady = Boolean(
    firstName.trim() && lastName.trim() && /^[^\s@]+@[^\s@]+$/.test(email.trim()),
  );
  const methodLabel = METHODS.find(([value]) => value === method)![1];
  const paymentPill = (
    <p
      className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ${settlement === "paid" ? "bg-emerald-50 text-emerald-800" : "bg-amber-100 text-amber-900"}`}
    >
      {t("calendar.targetManualBooking.paymentPill", {
        status:
          settlement === "paid"
            ? t("bookings.balancePaid")
            : t("calendar.targetManualBooking.unpaid"),
        method: t(methodLabel),
      })}
    </p>
  );
  // What the summary lists: each room's rate and each picked extra, with the server's amounts.
  const summaryLines = [
    ...stays.map((stay, index) => {
      const plan =
        stay.ratePlanId === "custom"
          ? t("calendar.targetManualBooking.customRate")
          : (roomTypes
              .find((type) => type.id === rooms.find((room) => room.id === stay.roomId)?.roomTypeId)
              ?.ratePlans.find((item) => item.id === stay.ratePlanId)?.name ?? "—");
      const serverStay = preview?.stays.find((item) => item.position === index + 1);
      return {
        key: `stay-${stay.key}`,
        label:
          stays.length > 1
            ? `#${rooms.find((room) => room.id === stay.roomId)?.roomNumber ?? "—"} · ${plan}`
            : plan,
        detail: null as string | null,
        amount: serverStay ? money(serverStay.appliedTotal.amountDecimal, preview!.currency) : "—",
      };
    }),
    ...addons.flatMap((addon) => {
      const line = addonSelection(addon, addonChoices[addon.id], stays);
      if (!line) return [];
      const serverAddon = preview?.addOns.find((item) => item.addonId === addon.id);
      return [
        {
          key: addon.id,
          label: addon.name,
          detail: addonDetail(addon, line).join(" × ") || null,
          amount: serverAddon ? money(serverAddon.total.amountDecimal, preview!.currency) : "—",
        },
      ];
    }),
  ];
  const checks: Array<[boolean, string]> = [
    [
      Boolean(preview),
      preview
        ? t("calendar.targetManualBooking.checkStay")
        : t("calendar.targetManualBooking.checkStayPending"),
    ],
    [
      leadReady,
      leadReady
        ? t("calendar.targetManualBooking.checkLead")
        : t("calendar.targetManualBooking.checkLeadPending"),
    ],
    [
      namedGuests.length === guestCards.length,
      guestCards.length
        ? t("calendar.targetManualBooking.checkOthers", {
            named: namedGuests.length,
            count: guestCards.length,
          })
        : t("calendar.targetManualBooking.checkNoOthers"),
    ],
  ];

  return (
    <Modal
      ariaLabel={t("calendar.targetManualBooking.ariaLabel")}
      onClose={locked ? () => undefined : onClose}
      maxWidth="6xl"
      bare
    >
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-gray-200 px-4 py-4 sm:px-7 sm:py-5">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-gray-900">
            {t("calendar.newBookingModal.title")}
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            {t("calendar.targetManualBooking.description")}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("common.close")}
          disabled={locked}
          onClick={onClose}
          className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-50"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {/* Phones: one scrolling column, the actions pinned below it. From lg: the form scrolls on the
          left, the summary on the right, and the actions stay under the summary (VAY-2417). */}
      <form
        id="target-manual-booking"
        aria-busy={submitting}
        onSubmit={submit}
        onChange={() => {
          if (!attemptLocked.current) attempt.current = null;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto bg-gray-50 sm:rounded-b-xl lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)_auto] lg:overflow-hidden"
      >
        <div className="relative min-w-0 lg:row-span-2 lg:overflow-y-auto">
          <fieldset disabled={locked} className="min-w-0 space-y-4 p-4 sm:p-6">
            <FormSection number={1} title={t("calendar.targetManualBooking.stay")}>
              <div className="space-y-3">
                {stays.map((stay, index) => {
                  const room = rooms.find((item) => item.id === stay.roomId),
                    roomType = roomTypes.find((item) => item.id === room?.roomTypeId),
                    occupancyExceeded = Boolean(
                      roomType && stay.adults + stay.children > roomType.maxOccupancy,
                    ),
                    conflict = conflicts.has(index),
                    noPlanConfigured = Boolean(roomType && roomType.ratePlans.length === 0),
                    serverError = stayError?.key === stay.key ? stayError : null,
                    serverStay = preview?.stays.find((item) => item.position === index + 1),
                    nights = Math.round(
                      (Date.parse(stay.checkOut) - Date.parse(stay.checkIn)) / 86_400_000,
                    ),
                    full = Boolean(
                      roomType?.maxOccupancy &&
                      stay.adults + stay.children >= roomType.maxOccupancy,
                    );
                  return (
                    <section
                      key={stay.key}
                      data-stay
                      aria-labelledby={`stay-title-${stay.key}`}
                      className={
                        stays.length > 1
                          ? "space-y-4 rounded-xl border border-gray-200 p-4"
                          : "space-y-4"
                      }
                    >
                      <div className="flex items-center justify-between">
                        <h4
                          id={`stay-title-${stay.key}`}
                          className="text-sm font-semibold text-gray-900"
                        >
                          {t("calendar.roomColumn")} {index + 1}
                        </h4>
                        {stays.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeStay(index)}
                            aria-label={t("calendar.targetManualBooking.removeRoom", {
                              number: index + 1,
                            })}
                            className="-my-3 min-h-11 px-2 text-xs font-medium text-red-600 hover:text-red-700"
                          >
                            {t("calendar.targetManualBooking.remove")}
                          </button>
                        )}
                      </div>
                      <label className={labelClass}>
                        <span>{t("calendar.newBookingModal.roomLabel")} *</span>
                        <select
                          ref={(node) => {
                            if (node) controls.current.set(`${stay.key}:roomId`, node);
                          }}
                          aria-label={t("calendar.targetManualBooking.roomField", {
                            number: index + 1,
                          })}
                          aria-invalid={conflict || serverError?.field === "roomId"}
                          aria-describedby={
                            [
                              conflict
                                ? `stay-conflict-${stay.key}`
                                : serverError?.field === "roomId"
                                  ? `stay-server-${stay.key}`
                                  : null,
                              roomType?.maxOccupancy ? `stay-capacity-${stay.key}` : null,
                            ]
                              .filter(Boolean)
                              .join(" ") || undefined
                          }
                          value={stay.roomId}
                          onChange={(event) => changeRoom(index, event.target.value)}
                          className={inputClass}
                          required
                        >
                          {roomTypes.map((type) => (
                            <optgroup key={type.id} label={type.name}>
                              {rooms
                                .filter((item) => item.roomTypeId === type.id)
                                .map((item) => (
                                  <option key={item.id} value={item.id}>
                                    #{item.roomNumber} — {type.name}
                                  </option>
                                ))}
                            </optgroup>
                          ))}
                        </select>
                        {!!roomType?.maxOccupancy && (
                          <span
                            id={`stay-capacity-${stay.key}`}
                            className="block font-normal text-gray-600"
                          >
                            {roomType.name} ·{" "}
                            {t("calendar.targetManualBooking.roomCapacity", {
                              count: roomType.maxOccupancy,
                            })}
                          </span>
                        )}
                      </label>
                      {/* One field for the stay's dates, as in the design (VAY-2417). */}
                      <div
                        role="group"
                        aria-labelledby={`stay-dates-${stay.key}`}
                        className="space-y-1.5"
                      >
                        <span
                          id={`stay-dates-${stay.key}`}
                          className="block text-[13px] font-medium text-gray-700"
                        >
                          {t("calendar.targetManualBooking.dates")} *
                        </span>
                        <div
                          className={`flex flex-wrap items-center gap-x-2 rounded-lg border bg-white px-3 sm:gap-x-3 sm:px-3.5 focus-within:border-transparent focus-within:ring-2 focus-within:ring-primary-500 ${serverError?.field === "checkIn" ? "border-red-500" : "border-gray-300"}`}
                        >
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            className="hidden size-[18px] shrink-0 text-gray-600 sm:block"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                          >
                            <rect x="3" y="5" width="18" height="16" rx="2" />
                            <path d="M3 10h18M8 3v4M16 3v4" />
                          </svg>
                          <label className="flex min-h-12 min-w-0 flex-1 basis-28 flex-col justify-center text-[11px] leading-tight text-gray-600 sm:flex-none sm:basis-auto">
                            {t("calendar.newBookingModal.checkInLabel")}
                            <input
                              ref={(node) => {
                                if (node) controls.current.set(`${stay.key}:checkIn`, node);
                              }}
                              aria-label={t("calendar.targetManualBooking.checkInField", {
                                number: index + 1,
                              })}
                              aria-invalid={serverError?.field === "checkIn"}
                              aria-describedby={
                                serverError?.field === "checkIn"
                                  ? `stay-server-${stay.key}`
                                  : undefined
                              }
                              type="date"
                              value={stay.checkIn}
                              onChange={(event) => {
                                const checkIn = event.target.value;
                                updateStay(index, {
                                  checkIn,
                                  ...(!stay.checkOut || stay.checkOut <= checkIn
                                    ? { checkOut: addDay(checkIn) }
                                    : {}),
                                });
                              }}
                              className="w-full min-w-0 bg-transparent p-0 text-sm font-medium text-gray-900 focus:outline-none"
                              required
                            />
                          </label>
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 24 24"
                            className="size-4 shrink-0 text-gray-500"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                          >
                            <path d="M5 12h14M13 6l6 6-6 6" />
                          </svg>
                          <label className="flex min-h-12 min-w-0 flex-1 basis-28 flex-col justify-center text-[11px] leading-tight text-gray-600 sm:flex-none sm:basis-auto">
                            {t("calendar.newBookingModal.checkOutLabel")}
                            <input
                              aria-label={t("calendar.targetManualBooking.checkOutField", {
                                number: index + 1,
                              })}
                              type="date"
                              min={addDay(stay.checkIn) || undefined}
                              value={stay.checkOut}
                              onChange={(event) =>
                                updateStay(index, { checkOut: event.target.value })
                              }
                              className="w-full min-w-0 bg-transparent p-0 text-sm font-medium text-gray-900 focus:outline-none"
                              required
                            />
                          </label>
                          {nights > 0 && (
                            <span className="my-2 ml-auto rounded-full bg-gray-100 px-2.5 py-1 text-[13px] font-medium text-gray-700">
                              {nights === 1
                                ? t("calendar.targetManualBooking.addonNightOne")
                                : t("calendar.targetManualBooking.addonNights", {
                                    count: nights,
                                  })}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-2 gap-4">
                          {(["adults", "children"] as const).map((kind) => {
                            const value = kind === "adults" ? stay.adults : stay.children,
                              atMin = value <= (kind === "adults" ? 1 : 0),
                              number = index + 1;
                            return (
                              <div key={kind} className="min-w-0 space-y-1.5">
                                <span
                                  id={`stay-${kind}-${stay.key}`}
                                  className="block text-[13px] font-medium text-gray-700"
                                >
                                  {kind === "adults"
                                    ? t("calendar.newBookingModal.adultsLabel")
                                    : t("calendar.newBookingModal.childrenLabel")}
                                  {kind === "children" && (
                                    <span className="font-normal text-gray-600">
                                      {" · "}
                                      {t("calendar.targetManualBooking.under18")}
                                    </span>
                                  )}
                                </span>
                                {/* aria-disabled, not disabled: a button that disables itself at
                                    the limit would drop focus. */}
                                <div
                                  role="group"
                                  aria-label={
                                    kind === "adults"
                                      ? t("calendar.targetManualBooking.adultsField", { number })
                                      : t("calendar.targetManualBooking.childrenField", { number })
                                  }
                                  aria-describedby={
                                    occupancyExceeded
                                      ? `stay-occupancy-${stay.key}`
                                      : kind === "adults" && serverError?.field === "adults"
                                        ? `stay-server-${stay.key}`
                                        : `stay-guests-${stay.key}`
                                  }
                                  className={`flex h-[46px] items-center overflow-hidden rounded-lg border bg-white ${occupancyExceeded ? "border-red-500" : "border-gray-300"}`}
                                >
                                  <button
                                    type="button"
                                    ref={(node) => {
                                      if (node && kind === "adults")
                                        controls.current.set(`${stay.key}:adults`, node);
                                    }}
                                    aria-label={
                                      kind === "adults"
                                        ? t("calendar.targetManualBooking.fewerAdults", { number })
                                        : t("calendar.targetManualBooking.fewerChildren", {
                                            number,
                                          })
                                    }
                                    aria-disabled={atMin}
                                    onClick={() => !atMin && setGuests(index, kind, value - 1)}
                                    className="flex h-full w-12 items-center justify-center text-gray-900 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 aria-disabled:cursor-not-allowed aria-disabled:bg-gray-50 aria-disabled:text-gray-400"
                                  >
                                    <svg
                                      aria-hidden="true"
                                      viewBox="0 0 24 24"
                                      className="size-4"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth={2.2}
                                    >
                                      <path d="M5 12h14" />
                                    </svg>
                                  </button>
                                  <span
                                    aria-live="polite"
                                    className="flex-1 text-center text-[15px] font-semibold tabular-nums text-gray-900"
                                  >
                                    {value}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={
                                      kind === "adults"
                                        ? t("calendar.targetManualBooking.moreAdults", { number })
                                        : t("calendar.targetManualBooking.moreChildren", { number })
                                    }
                                    aria-disabled={full}
                                    onClick={() => !full && setGuests(index, kind, value + 1)}
                                    className="flex h-full w-12 items-center justify-center text-gray-900 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 aria-disabled:cursor-not-allowed aria-disabled:bg-gray-50 aria-disabled:text-gray-400"
                                  >
                                    <svg
                                      aria-hidden="true"
                                      viewBox="0 0 24 24"
                                      className="size-4"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth={2.2}
                                    >
                                      <path d="M12 5v14M5 12h14" />
                                    </svg>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {!!roomType?.maxOccupancy && !occupancyExceeded && (
                          <p
                            id={`stay-guests-${stay.key}`}
                            className={`text-[13px] ${full ? "text-amber-800" : "text-gray-600"}`}
                          >
                            {full
                              ? t("calendar.targetManualBooking.roomFull", {
                                  capacity: roomType.maxOccupancy,
                                })
                              : t("calendar.targetManualBooking.guestsOfCapacity", {
                                  count: stay.adults + stay.children,
                                  capacity: roomType.maxOccupancy,
                                })}
                          </p>
                        )}
                      </div>
                      {/* Plans as cards with each one's total for this stay (VAY-2417). */}
                      <fieldset
                        role="radiogroup"
                        aria-invalid={serverError?.field === "ratePlanId"}
                        aria-label={t("calendar.targetManualBooking.ratePlanField", {
                          number: index + 1,
                        })}
                        aria-describedby={
                          serverError?.field === "ratePlanId"
                            ? `stay-server-${stay.key}`
                            : noPlanConfigured
                              ? `stay-no-plan-${stay.key}`
                              : undefined
                        }
                        className="space-y-2"
                      >
                        <legend className="text-[13px] font-medium text-gray-700">
                          {t("calendar.targetManualBooking.ratePlan")} *
                        </legend>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {[
                            ...(roomType?.ratePlans ?? []),
                            { id: "custom", name: t("calendar.targetManualBooking.customRate") },
                          ].map((plan) => {
                            const selected = stay.ratePlanId === plan.id,
                              total = selected
                                ? (serverStay?.appliedTotal ?? null)
                                : serverStay?.ratePlanTotals?.find(
                                    (item) => item.ratePlanId === plan.id,
                                  )?.total,
                              uniform =
                                selected &&
                                !!serverStay?.nightly.length &&
                                serverStay.nightly.every(
                                  (night) =>
                                    night.applied.amountDecimal ===
                                    serverStay.nightly[0]!.applied.amountDecimal,
                                );
                            return (
                              <label
                                key={plan.id}
                                className="flex cursor-pointer flex-col gap-1 rounded-xl border border-gray-300 bg-white p-3.5 has-[:checked]:border-primary-600 has-[:checked]:bg-primary-50/60 has-[:checked]:ring-1 has-[:checked]:ring-primary-600"
                              >
                                <span className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-gray-900">
                                    {plan.name}
                                  </span>
                                  <input
                                    type="radio"
                                    ref={(node) => {
                                      if (node && selected)
                                        controls.current.set(`${stay.key}:ratePlanId`, node);
                                    }}
                                    name={`ratePlan-${stay.key}`}
                                    value={plan.id}
                                    checked={selected}
                                    onChange={() =>
                                      updateStay(index, { ratePlanId: plan.id, nightlyRate: "" })
                                    }
                                    className="size-[18px] shrink-0 accent-primary-600"
                                  />
                                </span>
                                {total && preview && nights > 0 ? (
                                  <span className="flex flex-wrap items-baseline gap-x-1.5">
                                    <span className="text-lg font-bold tabular-nums text-gray-900">
                                      {money(total.amountDecimal, preview.currency)}
                                    </span>
                                    <span className="text-[13px] text-gray-600">
                                      {t(
                                        uniform || nights === 1
                                          ? "calendar.targetManualBooking.perNight"
                                          : "calendar.targetManualBooking.perNightAverage",
                                        {
                                          amount: money(
                                            perNight(total.amountDecimal, nights, preview.currency),
                                            preview.currency,
                                          ),
                                        },
                                      )}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-[13px] text-gray-600">
                                    {plan.id === "custom" && !selected
                                      ? t("calendar.targetManualBooking.customRateHint")
                                      : total === null && !selected
                                        ? stay.childAges.some((age) => childAge(age) === null)
                                          ? t("calendar.targetManualBooking.planNeedsAges")
                                          : t("calendar.targetManualBooking.planUnavailable")
                                        : selected && previewState === "loading"
                                          ? t("calendar.targetManualBooking.calculating")
                                          : "—"}
                                  </span>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </fieldset>
                      {stay.ratePlanId === "custom" && (
                        <label className={labelClass}>
                          <span>{t("calendar.targetManualBooking.customNightlyRate")}</span>
                          <input
                            ref={(node) => {
                              if (node) controls.current.set(`${stay.key}:nightlyRate`, node);
                            }}
                            aria-label={t("calendar.targetManualBooking.nightlyRateField", {
                              number: index + 1,
                            })}
                            aria-invalid={serverError?.field === "nightlyRate"}
                            aria-describedby={
                              serverError?.field === "nightlyRate"
                                ? `stay-server-${stay.key}`
                                : undefined
                            }
                            type="number"
                            min={0}
                            step="0.01"
                            value={stay.nightlyRate}
                            onChange={(event) =>
                              updateStay(index, { nightlyRate: event.target.value })
                            }
                            required
                            className={inputClass}
                          />
                        </label>
                      )}
                      {noPlanConfigured && (
                        <p id={`stay-no-plan-${stay.key}`} className="text-xs text-gray-600">
                          {t("calendar.targetManualBooking.noRatePlanConfigured")}
                        </p>
                      )}
                      {occupancyExceeded && (
                        <p
                          id={`stay-occupancy-${stay.key}`}
                          role="alert"
                          className="text-xs text-red-700"
                        >
                          {t("calendar.targetManualBooking.occupancyExceeded", {
                            count: roomType?.maxOccupancy ?? 0,
                          })}
                        </p>
                      )}
                      {conflict && (
                        <p
                          id={`stay-conflict-${stay.key}`}
                          role="alert"
                          className="text-xs text-red-700"
                        >
                          {t("calendar.targetManualBooking.roomOverlap")}
                        </p>
                      )}
                      {serverError && (
                        <p
                          id={`stay-server-${stay.key}`}
                          role="alert"
                          className="text-xs text-red-700"
                        >
                          {serverError.message}
                        </p>
                      )}
                      {serverStay?.nightly.length ? (
                        <details className="rounded-lg border border-gray-200 px-3.5">
                          <summary className="min-h-11 cursor-pointer py-3 text-[13px] font-medium text-gray-700">
                            {t("calendar.targetManualBooking.nightlyBreakdown", {
                              total: money(
                                serverStay.appliedTotal.amountDecimal,
                                preview!.currency,
                              ),
                            })}
                          </summary>
                          <ul className="space-y-2 pb-3.5 pt-1 text-[13px] tabular-nums text-gray-700">
                            {serverStay.nightly.map((night) => (
                              <li key={night.serviceDate} className="flex justify-between gap-3">
                                <span>{day(night.serviceDate)}</span>
                                <span>
                                  {night.standard &&
                                  night.standard.amountDecimal !== night.applied.amountDecimal
                                    ? `${money(night.standard.amountDecimal, preview!.currency)} → `
                                    : ""}
                                  {money(night.applied.amountDecimal, preview!.currency)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                    </section>
                  );
                })}{" "}
                <button
                  type="button"
                  onClick={addStay}
                  disabled={stays.length >= 20}
                  className="min-h-11 w-full rounded-lg border-[1.5px] border-dashed border-primary-300 bg-white px-3 py-2 text-sm font-medium text-primary-700 hover:bg-primary-50 disabled:border-gray-200 disabled:text-gray-400"
                >
                  {t("calendar.targetManualBooking.addRoom")}
                </button>{" "}
                {stays.length >= 20 && (
                  <p className="text-xs text-gray-500">
                    {t("calendar.targetManualBooking.roomLimitReached")}
                  </p>
                )}{" "}
              </div>
            </FormSection>
            <FormSection
              number={2}
              title={t("bookings.detail.guests")}
              note={guestCounts(
                stays.reduce(
                  (sum, stay) => sum + (Number.isInteger(stay.adults) ? stay.adults : 0),
                  0,
                ),
                stays.reduce((sum, stay) => sum + stay.childAges.length, 0),
              )}
            >
              <GuestCards
                stays={stays}
                drafts={guestDrafts}
                onDraft={(id, patch) => {
                  // A card that has both names again, or none, is no longer marked.
                  const next = { ...(guestDrafts[id] ?? EMPTY_GUEST), ...patch };
                  if (guestFocus?.id === id && !guestMissingName(next)) setGuestFocus(null);
                  setGuestDrafts((current) => ({ ...current, [id]: next }));
                }}
                leadCountry={countryCode}
                childAge={(stayIndex, child) => {
                  const stay = stays[stayIndex]!,
                    age = stay.childAges[child]!,
                    serverError =
                      stayError?.key === stay.key && stayError.field === "childAgesAtCheckIn";
                  return (
                    <label className={labelClass}>
                      {t("calendar.targetManualBooking.childAge")}
                      {stay.ratePlanId === "custom" ? "" : " *"}
                      <input
                        ref={(node) => {
                          if (node && child === 0)
                            controls.current.set(`${stay.key}:childAgesAtCheckIn`, node);
                        }}
                        aria-label={t("calendar.targetManualBooking.childAgeField", {
                          number: stayIndex + 1,
                          child: child + 1,
                        })}
                        aria-invalid={serverError || (age !== "" && childAge(age) === null)}
                        aria-describedby={serverError ? `stay-server-${stay.key}` : undefined}
                        type="number"
                        min={0}
                        max={17}
                        step={1}
                        value={age}
                        onChange={(event) =>
                          updateStay(stayIndex, {
                            childAges: stay.childAges.map((value, position) =>
                              position === child ? event.target.value : value,
                            ),
                          })
                        }
                        className={inputClass}
                        required={stay.ratePlanId !== "custom"}
                      />
                    </label>
                  );
                }}
                suggestedCountries={[countryCode, propertyCountry, phoneCountry]}
                focus={guestFocus}
                inputClass={inputClass}
                labelClass={labelClass}
                lead={
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <label className={labelClass}>
                        {" "}
                        {t("calendar.newBookingModal.firstNameLabel")} *{" "}
                        <input
                          value={firstName}
                          onChange={(e) => setFirstName(e.target.value)}
                          className={inputClass}
                          required
                        />{" "}
                      </label>
                      <label className={labelClass}>
                        {" "}
                        {t("calendar.newBookingModal.lastNameLabel")} *{" "}
                        <input
                          value={lastName}
                          onChange={(e) => setLastName(e.target.value)}
                          className={inputClass}
                          required
                        />{" "}
                      </label>{" "}
                    </div>
                    <label className={labelClass}>
                      {" "}
                      {t("calendar.newBookingModal.emailLabel")} *{" "}
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={inputClass}
                        required
                      />{" "}
                    </label>
                    <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                      <PhoneNumberInput
                        label={t("calendar.newBookingModal.phoneLabel")}
                        countryLabel={t("calendar.targetManualBooking.phoneCountryCode")}
                        countryPlaceholder={t(
                          "calendar.targetManualBooking.phoneCountryPlaceholder",
                        )}
                        country={phoneCountry}
                        number={phone}
                        onChange={(next) => {
                          setPhoneCountry(next.country);
                          setPhone(next.number);
                        }}
                        suggestedCountries={[propertyCountry]}
                        labelClassName="block text-[13px] font-medium text-gray-700"
                        inputClassName={inputClass}
                      />
                      <div>
                        <label
                          htmlFor={nationalityId}
                          className="block text-[13px] font-medium text-gray-700"
                        >
                          {t("bookings.detail.nationality")}
                        </label>
                        <CountryPicker
                          id={nationalityId}
                          label={t("bookings.detail.nationality")}
                          options={NATIONALITY_PICKER_OPTIONS}
                          value={countryCode}
                          onChange={setCountryCode}
                          placeholder={t("common.countryPicker.choose")}
                          suggested={[propertyCountry, phoneCountry]}
                          display="name"
                          clearable
                          className="mt-1.5"
                          triggerClassName={inputClass}
                        />
                        {phone.trim() && phoneCountryName && !countryCode && (
                          <button
                            type="button"
                            onClick={() => {
                              setCountryCode(phoneCountry);
                              // The button goes once used; keep keyboard focus in the dialog.
                              globalThis.document?.getElementById(nationalityId)?.focus();
                            }}
                            className="mt-1.5 min-h-11 rounded-full border border-dashed border-primary-300 bg-primary-50 px-3 text-xs font-medium text-primary-700 hover:bg-primary-100"
                          >
                            {t("calendar.targetManualBooking.useCountryFromPhone", {
                              country: phoneCountryName,
                            })}
                          </button>
                        )}
                      </div>{" "}
                    </div>
                  </div>
                }
              />
              {/* Shown as soon as one name too many is typed, next to the cards (VAY-2365/2366). */}
              {overCapacity && (
                <p role="alert" className="mt-2 text-xs text-red-700">
                  {t("calendar.targetManualBooking.guestsOverCapacity", {
                    count: namedGuests.length + 1,
                    capacity: guestCapacity,
                  })}
                </p>
              )}
            </FormSection>
            <FormSection
              number={3}
              title={t("calendar.targetManualBooking.extras")}
              note={t("calendar.targetManualBooking.optional")}
            >
              <div className="space-y-3">
                {" "}
                {addonState === "loading" && (
                  <p className="text-sm text-gray-500">
                    {t("calendar.targetManualBooking.loadingAddons")}
                  </p>
                )}{" "}
                {addonState === "error" && (
                  <p role="alert" className="text-sm text-red-700">
                    {t("calendar.targetManualBooking.addonsLoadError")}
                  </p>
                )}{" "}
                {addonState === "ready" && addons.length === 0 && (
                  <p className="text-sm text-gray-500">
                    {t("calendar.targetManualBooking.noActiveAddons")}
                  </p>
                )}{" "}
                {addons.map((addon) => {
                  const choice = addonChoices[addon.id],
                    line = addonSelection(addon, choice, stays),
                    transfer = isTransfer(addon),
                    max = addonMaxQuantity(addon),
                    serverAddon = preview?.addOns.find((item) => item.addonId === addon.id);
                  // Quantities follow the party (VAY-2417): a stepper only where neither the
                  // guests nor the vehicles decide and the extra allows more than 1.
                  const stepper = addonHasQuantity(addon) && max > 1 ? line : null;
                  const detail = line ? addonDetail(addon, line) : [];
                  return (
                    <div
                      key={addon.id}
                      data-addon
                      className="space-y-3 rounded-xl border border-gray-200 p-4 text-sm"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        {/* A minimum width for the name wraps the stepper below it on a phone. */}
                        {transfer ? (
                          <span className="min-w-[10rem] flex-1 truncate py-2 font-semibold text-gray-900">
                            {addon.name}
                          </span>
                        ) : (
                          <label className="flex min-h-11 min-w-[10rem] flex-1 items-center gap-3">
                            <input
                              type="checkbox"
                              className="size-5 shrink-0 accent-primary-600"
                              checked={Boolean(choice)}
                              onChange={(event) =>
                                chooseAddon(
                                  addon.id,
                                  event.target.checked
                                    ? { quantity: 1, pickup: false, dropOff: false }
                                    : null,
                                )
                              }
                            />
                            <span className="truncate font-semibold text-gray-900">
                              {addon.name}
                            </span>
                          </label>
                        )}
                        {stepper && choice && (
                          <div
                            role="group"
                            aria-label={t("calendar.targetManualBooking.addonQuantity", {
                              addon: addon.name,
                            })}
                            className="flex items-center gap-1 text-xs"
                          >
                            {stepButton(
                              addon,
                              { ...choice, quantity: stepper.packageCount - 1 },
                              false,
                              stepper.packageCount <= 1,
                            )}
                            <span
                              aria-live="polite"
                              className="w-6 text-center text-sm tabular-nums"
                            >
                              {stepper.packageCount}
                            </span>
                            {stepButton(
                              addon,
                              { ...choice, quantity: stepper.packageCount + 1 },
                              true,
                              stepper.packageCount >= max,
                            )}
                            <span className="text-gray-500">
                              {t("calendar.targetManualBooking.addonMax", { count: max })}
                            </span>
                          </div>
                        )}
                        <strong className="ml-auto w-20 text-right tabular-nums">
                          {serverAddon
                            ? money(serverAddon.total.amountDecimal, preview!.currency)
                            : "—"}
                        </strong>
                      </div>
                      {transfer && (
                        <div
                          role="group"
                          aria-label={addon.name}
                          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                        >
                          {(["pickup", "dropOff"] as const).map((trip) => {
                            const date = trip === "pickup" ? party.arrival : party.departure;
                            return (
                              <label
                                key={trip}
                                className="flex min-h-14 items-center gap-3 rounded-lg border border-gray-300 px-3.5 py-2 has-[:checked]:border-primary-600 has-[:checked]:bg-primary-50/60 has-[:disabled]:opacity-50"
                              >
                                <input
                                  type="checkbox"
                                  className="size-5 shrink-0 accent-primary-600"
                                  checked={Boolean(choice?.[trip])}
                                  disabled={!date}
                                  onChange={(event) => {
                                    const next = {
                                      quantity: choice?.quantity ?? 1,
                                      pickup: choice?.pickup ?? false,
                                      dropOff: choice?.dropOff ?? false,
                                      [trip]: event.target.checked,
                                    };
                                    chooseAddon(
                                      addon.id,
                                      next.pickup || next.dropOff ? next : null,
                                    );
                                  }}
                                />
                                {trip === "pickup"
                                  ? t("calendar.targetManualBooking.addonPickup", {
                                      date: day(date ?? ""),
                                    })
                                  : t("calendar.targetManualBooking.addonDropOff", {
                                      date: day(date ?? ""),
                                    })}
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {detail.length > 0 && (
                        <p className="rounded-lg bg-gray-50 px-3 py-2.5 text-[13px] text-gray-700">
                          {[
                            serverAddon
                              ? money(serverAddon.unitPrice.amountDecimal, preview!.currency)
                              : null,
                            ...detail,
                          ]
                            .filter(Boolean)
                            .join(" × ")}
                        </p>
                      )}
                    </div>
                  );
                })}{" "}
              </div>{" "}
            </FormSection>
            <FormSection
              number={4}
              title={t("calendar.targetManualBooking.sourceAndPayment")}
              note={
                <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
                  {t("calendar.targetManualBooking.channelIs", {
                    channel: t("calendar.newBookingModal.channelDirect"),
                  })}
                </span>
              }
            >
              <ChoicePills
                name="directSource"
                legend={`${t("calendar.targetManualBooking.bookedVia")} *`}
                value={source}
                onChange={setSource}
                options={SOURCES.map(([value, label]) => ({ value, label: t(label) }))}
              />
              <ChoicePills
                name="expectedMethod"
                legend={`${t("calendar.targetManualBooking.expectedPayment")} *`}
                value={method}
                onChange={setMethod}
                options={METHODS.map(([value, label]) => ({ value, label: t(label) }))}
              />
              <ChoicePills
                name="settlement"
                legend={t("calendar.targetManualBooking.paymentStatus")}
                value={settlement}
                onChange={setSettlement}
                options={[
                  { value: "unpaid", label: t("calendar.targetManualBooking.unpaid") },
                  {
                    value: "paid",
                    label: t("bookings.balancePaid"),
                    disabled: !canRecordPaidPayment,
                    describedBy: !canRecordPaidPayment ? "paid-help" : undefined,
                  },
                ]}
              />
              {!canRecordPaidPayment && (
                <p id="paid-help" className="-mt-2 text-xs text-gray-600">
                  {t("calendar.targetManualBooking.paidHelp")}
                </p>
              )}
            </FormSection>
            <FormSection
              number={5}
              title={t("calendar.targetManualBooking.notes")}
              note={t("calendar.targetManualBooking.optional")}
            >
              <label className={labelClass}>
                {t("calendar.targetManualBooking.specialRequests")}
                <textarea
                  name="specialRequests"
                  rows={3}
                  value={specialRequests}
                  onChange={(e) => setSpecialRequests(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                {t("calendar.targetManualBooking.privateNote")}
                <textarea
                  name="privateNote"
                  rows={3}
                  value={privateNote}
                  onChange={(e) => setPrivateNote(e.target.value)}
                  className={inputClass.replace("bg-white", "bg-amber-50")}
                />
              </label>
            </FormSection>
          </fieldset>
        </div>
        <aside
          aria-labelledby="booking-summary-title"
          className="mx-4 mb-4 space-y-4 rounded-xl border border-gray-200 bg-white p-5 sm:mx-6 lg:col-start-2 lg:row-start-1 lg:m-0 lg:overflow-y-auto lg:rounded-none lg:border-0 lg:border-l"
        >
          <h3 id="booking-summary-title" className="text-base font-semibold text-gray-900">
            {t("calendar.targetManualBooking.summary")}
          </h3>
          {stays.map((stay) => {
            const room = rooms.find((item) => item.id === stay.roomId),
              type = roomTypes.find((item) => item.id === room?.roomTypeId),
              nights = Math.round(
                (Date.parse(stay.checkOut) - Date.parse(stay.checkIn)) / 86_400_000,
              );
            return (
              <div key={stay.key} className="space-y-1 text-[13px] text-gray-600">
                <p className="text-[15px] font-semibold text-gray-900">
                  {room ? `#${room.roomNumber} — ${type?.name ?? ""}` : "—"}
                </p>
                <p>
                  {t("calendar.targetManualBooking.stayDates", {
                    checkIn: day(stay.checkIn),
                    checkOut: day(stay.checkOut),
                  })}
                  {nights > 0 &&
                    ` · ${nights === 1 ? t("calendar.targetManualBooking.addonNightOne") : t("calendar.targetManualBooking.addonNights", { count: nights })}`}
                </p>
                <p>{guestCounts(stay.adults, stay.childAges.length)}</p>
              </div>
            );
          })}
          <dl className="space-y-2.5 border-y border-gray-200 py-4">
            {summaryLines.map((line) => (
              <div key={line.key} className="flex justify-between gap-3 text-sm">
                <dt className="min-w-0 text-gray-700">
                  {line.label}
                  {line.detail && (
                    <span className="block text-xs text-gray-500">{line.detail}</span>
                  )}
                </dt>
                <dd className="shrink-0 tabular-nums text-gray-900">{line.amount}</dd>
              </div>
            ))}
          </dl>
          <div className="lg:hidden">{paymentPill}</div>
          <ul className="space-y-2 rounded-lg bg-gray-50 p-3">
            {checks.map(([ok, label]) => (
              <li key={label} className="flex items-center gap-2 text-[13px] text-gray-700">
                <span
                  aria-hidden="true"
                  className={`flex size-4 shrink-0 items-center justify-center rounded-full ${ok ? "bg-emerald-700" : "bg-white ring-[1.5px] ring-inset ring-gray-400"}`}
                >
                  {ok && (
                    <svg
                      viewBox="0 0 24 24"
                      className="size-2.5"
                      fill="none"
                      stroke="white"
                      strokeWidth={4}
                    >
                      <path d="M5 12l5 5 9-10" />
                    </svg>
                  )}
                </span>
                {label}
              </li>
            ))}
          </ul>
        </aside>
        {/* The total and the actions stay in view: pinned under the form on phones, under the
            summary from lg; alerts scroll here rather than push Create out (VAY-2417). */}
        <div className="sticky bottom-0 z-10 space-y-3 border-t border-gray-200 bg-white px-4 py-3 sm:px-6 lg:static lg:col-start-2 lg:row-start-2 lg:max-h-[50dvh] lg:overflow-y-auto lg:border-l lg:px-5 lg:py-4">
          {previewMessage && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              <span>{previewMessage}</span>
              {previewCanRetry && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMessage("");
                    setPreviewRetry((value) => value + 1);
                  }}
                  className="min-h-11 shrink-0 font-semibold underline underline-offset-2"
                >
                  {t("calendar.targetManualBooking.retryPricing")}
                </button>
              )}
            </div>
          )}
          {pricingNotice && (
            <p
              role="alert"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
            >
              {pricingNotice}
            </p>
          )}
          {capacityBlocked && overCapacity && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {t("calendar.targetManualBooking.guestsOverCapacity", {
                count: namedGuests.length + 1,
                capacity: guestCapacity,
              })}
            </p>
          )}
          {message && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            {/* Announces price changes; the line is always there, so updates are heard. */}
            <p
              aria-live="polite"
              className={`mr-auto text-sm font-semibold text-gray-900 lg:mr-0 lg:basis-full ${preview ? "lg:text-xl lg:font-bold" : "lg:font-normal lg:text-gray-600"}`}
            >
              {previewTotal}
            </p>
            <div className="hidden lg:block lg:basis-full">{paymentPill}</div>
            <button
              type="button"
              disabled={locked}
              onClick={onClose}
              className="min-h-11 rounded-lg px-4 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
            >
              {t("calendar.cancel")}
            </button>
            <button
              type="submit"
              disabled={
                (!preview && !retryLocked) ||
                submitting ||
                (!retryLocked && previewState === "loading")
              }
              className="min-h-11 rounded-lg bg-primary-600 px-5 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-50 lg:min-h-12 lg:flex-1 lg:text-[15px]"
            >
              {submitting
                ? t("calendar.newBookingModal.creating")
                : retryLocked
                  ? t("calendar.targetManualBooking.retryCreation")
                  : t("calendar.newBookingModal.createBooking")}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** A numbered card of the New Booking form (VAY-2417). */
function FormSection({
  number,
  title,
  note,
  children,
}: {
  number: number;
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-5"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-primary-50 text-[13px] font-semibold text-primary-700"
        >
          {number}
        </span>
        <h3 id={id} className="text-base font-semibold text-gray-900">
          {title}
        </h3>
        {note && <span className="ml-auto text-[13px] text-gray-600">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** One choice as pills: native radios underneath, so arrow keys move between them. */
function ChoicePills<T extends string>({
  name,
  legend,
  value,
  onChange,
  options,
}: {
  name: string;
  legend: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string; disabled?: boolean; describedBy?: string }>;
}) {
  return (
    <fieldset>
      <legend className="text-[13px] font-medium text-gray-700">{legend}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => (
          // relative: the visually hidden radio stays inside the scrolling form.
          <label key={option.value} className="relative">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              aria-describedby={option.describedBy}
              onChange={() => onChange(option.value)}
              className="peer sr-only"
            />
            <span className="flex min-h-11 cursor-pointer items-center rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 peer-checked:border-primary-600 peer-checked:bg-primary-50 peer-checked:font-semibold peer-checked:text-primary-700 peer-focus-visible:ring-2 peer-focus-visible:ring-primary-500 peer-focus-visible:ring-offset-1 peer-disabled:cursor-not-allowed peer-disabled:text-gray-400">
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
