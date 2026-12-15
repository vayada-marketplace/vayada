import type { BookingPageLanguage, PaymentMethodLabelKey } from "@vayada/locale-constants";

/** VAY-2680: the words of the guest's emails, one per booking page language. The cancellation
 * line and the main labels are the confirmation page's words; a test keeps them so (bookingEmailTexts.test.ts). */
export type GuestEmailTexts = {
  /** The language dates, amounts and countries are written in. */
  dates: string;
  subject: (reference: string) => string;
  greeting: (name: string | null) => string;
  confirmed: (property: string | null) => string;
  stay: (from: string, to: string) => string;
  closing: string;
  /** One "label: value" line. */
  line: (label: string, value: string) => string;
  labels: Record<
    | "total"
    | "paidByCard"
    | "dueAtHotel"
    | "balance"
    | "paymentMethod"
    | "guests"
    | "rooms"
    | "accommodation"
    | "withOffer"
    | "addons"
    | "specialRequests"
    | "cancellation"
    | "reference"
    | "where"
    | "arrivalDirections"
    | "maps",
    string
  >;
  payment: Record<PaymentMethodLabelKey, string>;
  party: (adults: number, children: number) => string;
  noAddons: string;
  theProperty: string;
  room: string;
  /** What the booking page showed of a room elsewhere: its area, or just that there is one. */
  area: (area: string | null) => string;
  exactAddress: string;
  exactSpot: string;
  days: (count: number) => string;
  /** VAY-2707: "Booking request received" and "Booking request accepted". */
  requestReceived: {
    subject: (reference: string) => string;
    lead: (property: string | null) => string;
    next: string;
  };
  requestAccepted: {
    subject: (reference: string) => string;
    lead: (property: string | null) => string;
    /** Decision 308: says the stay is now booked, after the lead. */
    confirmedNow: string;
  };
  /** VAY-2707: "Booking canceled" (by the guest or the hotel) and "Booking updated". */
  canceled: {
    subject: (reference: string) => string;
    byGuest: (property: string | null) => string;
    byHotel: (property: string | null) => string;
  };
  updated: {
    subject: (reference: string) => string;
    lead: (property: string | null) => string;
  };
  /** The label above a message the hotel wrote to the guest. */
  messageFromUs: string;
  /** The cancel preview's money line, as the booking page words it (`myBooking`). */
  refundLine: Record<
    "fullRefund" | "partialRefund" | "noRefund" | "noPaymentToRefund" | "unpaidCancellationFee",
    string
  >;
  /** VAY-2707: the rest of the guest's emails. `p` is the hotel's name; null only in theory. */
  declined: {
    subject: (reference: string) => string;
    lead: (p: string | null) => string;
    /** Decision 310: a card request's hold, as the confirmation page words it (`declinedCardSubtitle`). */
    cardHoldReleased: string;
  };
  pending: {
    subject: (reference: string) => string;
    leadBank: (p: string | null) => string;
    leadPaypal: (p: string | null) => string;
    amountDue: string;
    paypalTo: (email: string) => string;
    deadline: string;
    addReference: string;
    confirmsOnArrival: string;
  };
  reminder: {
    subject: (reference: string) => string;
    lead: (p: string | null) => string;
    makeSure: string;
    contactIfLate: (p: string | null) => string;
  };
  expired: {
    subject: (reference: string) => string;
    lead: (p: string | null) => string;
    noPayment: string;
    alreadySent: (p: string | null) => string;
    /** Decision 310: every expired booking says so. */
    nothingCharged: string;
  };
  extrasConfirmed: {
    subject: (reference: string) => string;
    lead: (p: string | null) => string;
    payAtHotel: (total: string) => string;
  };
  extrasDeclined: {
    subject: (reference: string) => string;
    /** Decision 310: one extra is named in the singular. */
    lead: (p: string | null, extras: string, count: number) => string;
  };
  /** A payment deadline that isn't known. */
  deadlineSoon: string;
  /** The bank details added when the email is sent; the hotel's own details stay as typed. */
  bank: {
    title: string;
    accountHolder: string;
    bank: string;
    iban: string;
    accountNumber: string;
    swift: string;
  };
  /** The confirmation page's cancellation line, by part (`confirmation.cancelLine`). */
  cancelLine: Readonly<Partial<Record<string, string>>>;
};

const colon = (label: string, value: string) => `${label}: ${value}`;

/** "2 Erwachsene, 1 Kind"; without children, only the adults. */
const party =
  (adult: string, adults: string, child: string, children: string) =>
  (grown: number, young: number) =>
    `${grown} ${grown === 1 ? adult : adults}${young > 0 ? `, ${young} ${young === 1 ? child : children}` : ""}`;

export const GUEST_EMAIL_TEXTS: Readonly<Record<BookingPageLanguage, GuestEmailTexts>> = {
  // Word for word the English of every guest email before VAY-2680.
  en: {
    dates: "en-GB",
    subject: (reference) => `Booking confirmed - ${reference}`,
    greeting: (name) => `Hi ${name ?? "there"},`,
    confirmed: (property) => `Your booking at ${property ?? "our property"} is confirmed.`,
    stay: (from, to) => `Stay: ${from} to ${to}`,
    closing: "We look forward to welcoming you!",
    line: colon,
    labels: {
      total: "Total",
      paidByCard: "Paid by card",
      dueAtHotel: "Due at the hotel",
      balance: "Balance",
      paymentMethod: "Payment method",
      guests: "Guests",
      rooms: "Rooms",
      accommodation: "Accommodation",
      withOffer: "Included with your offer",
      addons: "Add-ons",
      specialRequests: "Special requests",
      cancellation: "Cancellation",
      reference: "Booking reference",
      where: "Where you'll stay",
      arrivalDirections: "Arrival directions",
      maps: "Open in Google Maps",
    },
    payment: {
      card: "Card",
      creditCard: "Credit Card",
      payAtProperty: "Pay at the hotel",
      bankTransfer: "Bank Transfer",
      cash: "Cash",
      manualCard: "Manual Card",
      paypal: "PayPal",
      xendit: "Xendit",
      other: "Other",
    },
    // Always says the children, as before; one of each is singular.
    party: (adults, children) =>
      `${adults} ${adults === 1 ? "adult" : "adults"}, ${children} ${children === 1 ? "child" : "children"}`,
    noAddons: "None",
    theProperty: "The property",
    room: "Room",
    area: (area) =>
      area
        ? `Your booking page showed the area, ${area}.`
        : "Your booking page showed only the area.",
    exactAddress: "This is the exact address.",
    exactSpot: "The link below has the exact spot.",
    days: (count) => `${count} ${count === 1 ? "day" : "days"}`,
    requestReceived: {
      subject: (reference) => `Booking request received - ${reference}`,
      lead: (property) => `We've received your booking request for ${property ?? "our property"}.`,
      next: "We'll review it and let you know as soon as possible.",
    },
    requestAccepted: {
      subject: (reference) => `Booking request accepted - ${reference}`,
      lead: (property) => `We've accepted your booking request for ${property ?? "our property"}.`,
      confirmedNow: "Your booking is now confirmed.",
    },
    canceled: {
      subject: (reference) => `Booking canceled - ${reference}`,
      byGuest: (property) => `You canceled your booking at ${property ?? "our property"}.`,
      byHotel: (property) => `We've canceled your booking at ${property ?? "our property"}.`,
    },
    updated: {
      subject: (reference) => `Booking updated - ${reference}`,
      lead: (property) => `We've updated your booking at ${property ?? "our property"}.`,
    },
    messageFromUs: "Message from us",
    refundLine: {
      fullRefund: "You will receive a full refund of {amount}.",
      partialRefund: "You will receive a partial refund of {amount} ({percentage}%).",
      noRefund: "No refund will be issued for this cancellation.",
      noPaymentToRefund: "No payment was collected, so there is nothing to refund.",
      unpaidCancellationFee:
        "No payment was collected, so there is nothing to refund. Under your booking terms, the property may charge a cancellation fee of {amount}.",
    },
    declined: {
      subject: (reference) => `Booking request update - ${reference}`,
      lead: (p) => `We couldn't accept your booking request for ${p ?? "our property"}.`,
      cardHoldReleased: "Any authorization hold on your card has been released.",
    },
    pending: {
      subject: (reference) => `Your room is reserved pending payment - ${reference}`,
      leadBank: (p) =>
        `We've reserved your room at ${p ?? "our property"} while we wait for your bank transfer.`,
      leadPaypal: (p) =>
        `We've reserved your room at ${p ?? "our property"} while we wait for your PayPal payment.`,
      amountDue: "Amount due",
      paypalTo: (email) => `Please send it by PayPal to ${email}.`,
      deadline: "Payment deadline",
      addReference: "Please add your booking reference to the payment",
      confirmsOnArrival:
        "The hotel confirms your booking once your payment has arrived. If we don't receive it by the deadline, the booking expires and the room is released.",
    },
    reminder: {
      subject: (reference) => `Reminder: your bank transfer is due - ${reference}`,
      lead: (p) =>
        `Your room at ${p ?? "our property"} is still reserved, but we haven't received your bank transfer yet.`,
      makeSure:
        "Please make sure it reaches the hotel before the deadline: bank transfers can take a few days. If it doesn't arrive by then, the booking is released.",
      contactIfLate: (p) =>
        `If your transfer might arrive late, please contact ${p ?? "our property"}.`,
    },
    expired: {
      subject: (reference) => `Booking expired - ${reference}`,
      lead: (p) => `Your booking for ${p ?? "our property"} has expired.`,
      noPayment: "We didn't receive your payment by the deadline, so the room is no longer held.",
      alreadySent: (p) =>
        `If you've already sent the money, please contact ${p ?? "our property"}.`,
      nothingCharged: "Nothing has been charged.",
    },
    extrasConfirmed: {
      subject: (reference) => `Your extras are confirmed - ${reference}`,
      lead: (p) => `We've confirmed your extras for your stay at ${p ?? "our property"}:`,
      payAtHotel: (total) => `You pay ${total} at the hotel. Nothing has been charged.`,
    },
    extrasDeclined: {
      subject: (reference) => `About your extras - ${reference}`,
      lead: (p, extras, count) =>
        `We can't offer ${count === 1 ? "this extra" : "these extras"} for your stay at ${p ?? "our property"}: ${extras}. Nothing has been charged.`,
    },
    deadlineSoon: "as soon as possible",
    bank: {
      title: "Bank transfer instructions",
      accountHolder: "Account holder",
      bank: "Bank",
      iban: "IBAN",
      accountNumber: "Account number",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Free cancellation until the end of {date}, hotel time.",
      freeUntilAfter: "If you cancel after that, you pay the full amount ({amount}).",
      refundsUntil: "Refunds until the end of {date}, hotel time.",
      refundsUntilAfter:
        "What you get back depends on when you cancel. If you cancel after that, you pay the full amount ({amount}).",
      freeEnded: "Free cancellation ended on {date}.",
      noRefund: "Refunds ended on {date}.",
      nonRefundable: "Non-refundable.",
      lateBooking: "No free cancellation: booked less than {days} before arrival.",
      payFull: "If you cancel or don't arrive, you pay the full amount ({amount}).",
      rooms: "Your rooms cancel differently.",
      "room.freeUntil": "{rooms}: free until the end of {date}.",
      "room.refundsUntil": "{rooms}: refunds until the end of {date}.",
      "room.freeEnded": "{rooms}: free cancellation has ended.",
      "room.noRefund": "{rooms}: no refund any more.",
      "room.nonRefundable": "{rooms}: non-refundable.",
      "room.lateBooking": "{rooms}: no free cancellation.",
    },
  },
  de: {
    dates: "de-DE",
    subject: (reference) => `Buchung bestätigt - ${reference}`,
    greeting: (name) => (name ? `Hallo ${name},` : "Guten Tag,"),
    confirmed: (property) =>
      property ? `Ihre Buchung bei ${property} ist bestätigt.` : "Ihre Buchung ist bestätigt.",
    stay: (from, to) => `Aufenthalt: ${from} bis ${to}`,
    closing: "Wir freuen uns auf Sie!",
    line: colon,
    labels: {
      total: "Gesamt",
      paidByCard: "Mit Karte bezahlt",
      dueAtHotel: "Fällig im Hotel",
      balance: "Offener Betrag",
      paymentMethod: "Zahlungsart",
      guests: "Gäste",
      rooms: "Zimmer",
      accommodation: "Unterkunft",
      withOffer: "Inklusive mit Ihrem Angebot",
      addons: "Zusatzleistungen",
      specialRequests: "Besondere Wünsche",
      cancellation: "Stornierung",
      reference: "Buchungsreferenz",
      where: "Hier wohnen Sie",
      arrivalDirections: "Hinweise zur Anreise",
      maps: "In Google Maps öffnen",
    },
    payment: {
      card: "Karte",
      creditCard: "Kreditkarte",
      payAtProperty: "Vor Ort bezahlen",
      bankTransfer: "Banküberweisung",
      cash: "Barzahlung",
      manualCard: "Karte",
      paypal: "PayPal",
      xendit: "QRIS / E-Wallet / Banküberweisung",
      other: "Andere",
    },
    party: party("Erwachsener", "Erwachsene", "Kind", "Kinder"),
    noAddons: "Keine",
    theProperty: "Die Unterkunft",
    room: "Zimmer",
    area: (area) =>
      area
        ? `Auf der Buchungsseite war nur das Gebiet angegeben: ${area}.`
        : "Auf der Buchungsseite war nur das Gebiet angegeben.",
    exactAddress: "Oben steht die genaue Adresse.",
    exactSpot: "Der Link unten zeigt die genaue Stelle.",
    days: (count) => `${count} ${count === 1 ? "Tag" : "Tage"}`,
    requestReceived: {
      subject: (reference) => `Buchungsanfrage erhalten - ${reference}`,
      lead: (property) =>
        property
          ? `Ihre Buchungsanfrage für ${property} ist bei uns eingegangen.`
          : "Ihre Buchungsanfrage ist bei uns eingegangen.",
      next: "Wir prüfen Ihre Anfrage und melden uns so schnell wie möglich bei Ihnen.",
    },
    requestAccepted: {
      subject: (reference) => `Buchungsanfrage angenommen - ${reference}`,
      lead: (property) =>
        property
          ? `Ihre Buchungsanfrage für ${property} wurde angenommen.`
          : "Ihre Buchungsanfrage wurde angenommen.",
      confirmedNow: "Ihre Buchung ist damit bestätigt.",
    },
    canceled: {
      subject: (reference) => `Buchung storniert - ${reference}`,
      byGuest: (property) =>
        property
          ? `Sie haben Ihre Buchung bei ${property} storniert.`
          : "Sie haben Ihre Buchung storniert.",
      byHotel: (property) =>
        property
          ? `Ihre Buchung bei ${property} wurde von uns storniert.`
          : "Ihre Buchung wurde von uns storniert.",
    },
    updated: {
      subject: (reference) => `Buchung geändert - ${reference}`,
      lead: (property) =>
        property
          ? `Ihre Buchung bei ${property} wurde von uns geändert.`
          : "Ihre Buchung wurde von uns geändert.",
    },
    messageFromUs: "Nachricht von uns",
    refundLine: {
      fullRefund: "Sie erhalten eine vollständige Rückerstattung von {amount}.",
      partialRefund: "Sie erhalten eine teilweise Rückerstattung von {amount} ({percentage}%).",
      noRefund: "Für diese Stornierung wird keine Rückerstattung gewährt.",
      noPaymentToRefund:
        "Es wurde keine Zahlung eingezogen, daher ist keine Rückerstattung erforderlich.",
      unpaidCancellationFee:
        "Es wurde keine Zahlung eingezogen, daher gibt es nichts zu erstatten. Gemäß Ihren Buchungsbedingungen kann die Unterkunft eine Stornogebühr von {amount} berechnen.",
    },
    declined: {
      subject: (reference) => `Zu Ihrer Buchungsanfrage - ${reference}`,
      lead: (p) => `Ihre Buchungsanfrage bei ${p ?? "uns"} konnten wir leider nicht annehmen.`,
      cardHoldReleased: "Die Autorisierung auf Ihrer Karte wurde freigegeben.",
    },
    pending: {
      subject: (reference) => `Ihr Zimmer ist bis zur Zahlungsfrist reserviert - ${reference}`,
      leadBank: (p) =>
        `Ihr Zimmer bei ${p ?? "uns"} ist für Sie reserviert, während wir auf Ihre Überweisung warten.`,
      leadPaypal: (p) =>
        `Ihr Zimmer bei ${p ?? "uns"} ist für Sie reserviert, während wir auf Ihre PayPal-Zahlung warten.`,
      amountDue: "Zu zahlender Betrag",
      paypalTo: (email) => `Bitte senden Sie den Betrag per PayPal an ${email}.`,
      deadline: "Zahlungsfrist",
      addReference: "Bitte geben Sie bei der Zahlung Ihre Buchungsreferenz an",
      confirmsOnArrival:
        "Das Hotel bestätigt Ihre Buchung, sobald Ihre Zahlung eingegangen ist. Geht sie nicht bis zum Ablauf der Frist ein, verfällt die Buchung und das Zimmer wird wieder freigegeben.",
    },
    reminder: {
      subject: (reference) => `Erinnerung: Ihre Überweisung ist fällig - ${reference}`,
      lead: (p) =>
        `Ihr Zimmer bei ${p ?? "uns"} ist weiterhin reserviert, aber Ihre Überweisung ist noch nicht eingegangen.`,
      makeSure:
        "Bitte sorgen Sie dafür, dass Ihre Überweisung vor Ablauf der Frist beim Hotel eingeht: Überweisungen können einige Tage dauern. Geht sie bis dahin nicht ein, verfällt die Buchung.",
      contactIfLate: (p) =>
        `Falls Ihre Überweisung zu spät eingehen könnte, wenden Sie sich bitte an ${p ?? "das Hotel"}.`,
    },
    expired: {
      subject: (reference) => `Buchung abgelaufen - ${reference}`,
      lead: (p) => `Ihre Buchung bei ${p ?? "uns"} ist abgelaufen.`,
      noPayment:
        "Ihre Zahlung ist nicht bis zum Ablauf der Frist eingegangen, daher ist das Zimmer nicht mehr reserviert.",
      alreadySent: (p) =>
        `Falls Sie bereits bezahlt haben, wenden Sie sich bitte an ${p ?? "das Hotel"}.`,
      nothingCharged: "Es wurde nichts berechnet.",
    },
    extrasConfirmed: {
      subject: (reference) => `Ihre Zusatzleistungen sind bestätigt - ${reference}`,
      lead: (p) => `Ihre Zusatzleistungen für Ihren Aufenthalt bei ${p ?? "uns"} sind bestätigt:`,
      payAtHotel: (total) => `Sie zahlen ${total} im Hotel. Es wurde nichts berechnet.`,
    },
    extrasDeclined: {
      subject: (reference) => `Zu Ihren Zusatzleistungen - ${reference}`,
      lead: (p, extras, count) =>
        `${count === 1 ? "Diese Zusatzleistung" : "Diese Zusatzleistungen"} können wir für Ihren Aufenthalt bei ${p ?? "uns"} leider nicht anbieten: ${extras}. Es wurde nichts berechnet.`,
    },
    deadlineSoon: "so bald wie möglich",
    bank: {
      title: "Angaben für die Überweisung",
      accountHolder: "Kontoinhaber",
      bank: "Bank",
      iban: "IBAN",
      accountNumber: "Kontonummer",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Kostenlose Stornierung bis Ende {date}, Ortszeit des Hotels.",
      freeUntilAfter: "Bei einer späteren Stornierung zahlen Sie den Gesamtbetrag ({amount}).",
      refundsUntil: "Erstattung bis Ende {date}, Ortszeit des Hotels.",
      refundsUntilAfter:
        "Wie viel Sie zurückbekommen, hängt davon ab, wann Sie stornieren. Bei einer späteren Stornierung zahlen Sie den Gesamtbetrag ({amount}).",
      freeEnded: "Die kostenlose Stornierung ist am {date} abgelaufen.",
      noRefund: "Eine Erstattung war bis {date} möglich.",
      nonRefundable: "Nicht erstattbar.",
      lateBooking: "Keine kostenlose Stornierung: weniger als {days} vor der Anreise gebucht.",
      payFull: "Wenn Sie stornieren oder nicht anreisen, zahlen Sie den Gesamtbetrag ({amount}).",
      rooms: "Für Ihre Zimmer gelten unterschiedliche Stornobedingungen.",
      "room.freeUntil": "{rooms}: kostenlos stornierbar bis Ende {date}.",
      "room.refundsUntil": "{rooms}: Erstattung bis Ende {date}.",
      "room.freeEnded": "{rooms}: kostenlose Stornierung abgelaufen.",
      "room.noRefund": "{rooms}: keine Erstattung mehr.",
      "room.nonRefundable": "{rooms}: nicht erstattbar.",
      "room.lateBooking": "{rooms}: keine kostenlose Stornierung.",
    },
  },
  es: {
    dates: "es-ES",
    subject: (reference) => `Reserva confirmada - ${reference}`,
    greeting: (name) => (name ? `Hola, ${name}:` : "Hola:"),
    confirmed: (property) =>
      property ? `Tu reserva en ${property} está confirmada.` : "Tu reserva está confirmada.",
    stay: (from, to) => `Estancia: ${from} – ${to}`,
    closing: "¡Te esperamos!",
    line: colon,
    labels: {
      total: "Total",
      paidByCard: "Pagado con tarjeta",
      dueAtHotel: "A pagar en el hotel",
      balance: "Importe pendiente",
      paymentMethod: "Forma de pago",
      guests: "Huéspedes",
      rooms: "Habitaciones",
      accommodation: "Alojamiento",
      withOffer: "Incluido con tu oferta",
      addons: "Extras",
      specialRequests: "Peticiones especiales",
      cancellation: "Cancelación",
      reference: "Referencia de reserva",
      where: "Dónde te alojarás",
      arrivalDirections: "Cómo llegar",
      maps: "Abrir en Google Maps",
    },
    payment: {
      card: "Tarjeta",
      creditCard: "Tarjeta de crédito",
      payAtProperty: "Pagar en el hotel",
      bankTransfer: "Transferencia bancaria",
      cash: "Efectivo",
      manualCard: "Tarjeta",
      paypal: "PayPal",
      xendit: "QRIS / Monedero electrónico / Transferencia bancaria",
      other: "Otra",
    },
    party: party("adulto", "adultos", "niño", "niños"),
    noAddons: "Ninguno",
    theProperty: "El establecimiento",
    room: "Habitación",
    area: (area) =>
      area
        ? `En la página de reservas solo se mostraba la zona: ${area}.`
        : "En la página de reservas solo se mostraba la zona.",
    exactAddress: "La dirección de arriba es la exacta.",
    exactSpot: "El enlace de abajo muestra el punto exacto.",
    days: (count) => `${count} ${count === 1 ? "día" : "días"}`,
    requestReceived: {
      subject: (reference) => `Solicitud de reserva recibida - ${reference}`,
      lead: (property) =>
        property
          ? `Hemos recibido tu solicitud de reserva en ${property}.`
          : "Hemos recibido tu solicitud de reserva.",
      next: "La revisaremos y te responderemos lo antes posible.",
    },
    requestAccepted: {
      subject: (reference) => `Solicitud de reserva aceptada - ${reference}`,
      lead: (property) =>
        property
          ? `Hemos aceptado tu solicitud de reserva en ${property}.`
          : "Hemos aceptado tu solicitud de reserva.",
      confirmedNow: "Tu reserva ya está confirmada.",
    },
    canceled: {
      subject: (reference) => `Reserva cancelada - ${reference}`,
      byGuest: (property) =>
        property ? `Has cancelado tu reserva en ${property}.` : "Has cancelado tu reserva.",
      byHotel: (property) =>
        property ? `Hemos cancelado tu reserva en ${property}.` : "Hemos cancelado tu reserva.",
    },
    updated: {
      subject: (reference) => `Reserva modificada - ${reference}`,
      lead: (property) =>
        property ? `Hemos modificado tu reserva en ${property}.` : "Hemos modificado tu reserva.",
    },
    messageFromUs: "Un mensaje para ti",
    refundLine: {
      fullRefund: "Recibirás un reembolso completo de {amount}.",
      partialRefund: "Recibirás un reembolso parcial de {amount} ({percentage}%).",
      noRefund: "No se emitirá reembolso por esta cancelación.",
      noPaymentToRefund: "No se cobró ningún pago, por lo que no hay nada que reembolsar.",
      unpaidCancellationFee:
        "No se cobró ningún pago, por lo que no hay nada que reembolsar. Según las condiciones de tu reserva, el alojamiento puede cobrar un cargo por cancelación de {amount}.",
    },
    declined: {
      subject: (reference) => `Sobre tu solicitud de reserva - ${reference}`,
      lead: (p) => `No hemos podido aceptar tu solicitud de reserva en ${p ?? "el alojamiento"}.`,
      cardHoldReleased: "La retención de autorización en tu tarjeta ha sido liberada.",
    },
    pending: {
      subject: (reference) => `Tu habitación está reservada a la espera del pago - ${reference}`,
      leadBank: (p) =>
        `Hemos reservado tu habitación en ${p ?? "el alojamiento"} mientras esperamos tu transferencia bancaria.`,
      leadPaypal: (p) =>
        `Hemos reservado tu habitación en ${p ?? "el alojamiento"} mientras esperamos tu pago por PayPal.`,
      amountDue: "Importe a pagar",
      paypalTo: (email) => `Envíalo por PayPal a ${email}.`,
      deadline: "Fecha límite de pago",
      addReference: "Indica tu referencia de reserva en el concepto del pago",
      confirmsOnArrival:
        "El hotel confirmará tu reserva cuando llegue tu pago. Si no lo recibimos antes de la fecha límite, la reserva caduca y la habitación queda libre.",
    },
    reminder: {
      subject: (reference) =>
        `Recordatorio: tu transferencia bancaria está pendiente - ${reference}`,
      lead: (p) =>
        `Tu habitación en ${p ?? "el alojamiento"} sigue reservada, pero aún no hemos recibido tu transferencia bancaria.`,
      makeSure:
        "Asegúrate de que tu transferencia llegue al hotel antes de la fecha límite: las transferencias pueden tardar unos días. Si no llega a tiempo, la reserva caduca.",
      contactIfLate: (p) =>
        `Si crees que tu transferencia llegará tarde, ponte en contacto con ${p ?? "el alojamiento"}.`,
    },
    expired: {
      subject: (reference) => `Reserva caducada - ${reference}`,
      lead: (p) => `Tu reserva en ${p ?? "el alojamiento"} ha caducado.`,
      noPayment:
        "No hemos recibido tu pago antes de la fecha límite, así que la habitación ya no está reservada.",
      alreadySent: (p) =>
        `Si ya has enviado el dinero, ponte en contacto con ${p ?? "el alojamiento"}.`,
      nothingCharged: "No se ha cobrado nada.",
    },
    extrasConfirmed: {
      subject: (reference) => `Tus extras están confirmados - ${reference}`,
      lead: (p) => `Hemos confirmado tus extras para tu estancia en ${p ?? "el alojamiento"}:`,
      payAtHotel: (total) => `Pagas ${total} en el hotel. No se ha cobrado nada.`,
    },
    extrasDeclined: {
      subject: (reference) => `Sobre tus extras - ${reference}`,
      lead: (p, extras, count) =>
        `No podemos ofrecer ${count === 1 ? "este extra" : "estos extras"} para tu estancia en ${p ?? "el alojamiento"}: ${extras}. No se ha cobrado nada.`,
    },
    deadlineSoon: "lo antes posible",
    bank: {
      title: "Datos para la transferencia",
      accountHolder: "Titular de la cuenta",
      bank: "Banco",
      iban: "IBAN",
      accountNumber: "Número de cuenta",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Cancelación gratuita hasta el final del {date}, hora local del hotel.",
      freeUntilAfter: "Si cancelas después, pagas el importe total ({amount}).",
      refundsUntil: "Reembolso hasta el final del {date}, hora local del hotel.",
      refundsUntilAfter:
        "Lo que recuperas depende de cuándo canceles. Si cancelas después, pagas el importe total ({amount}).",
      freeEnded: "La cancelación gratuita terminó el {date}.",
      noRefund: "El plazo de reembolso terminó el {date}.",
      nonRefundable: "No reembolsable.",
      lateBooking: "Sin cancelación gratuita: reservaste con menos de {days} de antelación.",
      payFull: "Si cancelas o no te presentas, pagas el importe total ({amount}).",
      rooms: "Tus habitaciones tienen condiciones de cancelación distintas.",
      "room.freeUntil": "{rooms}: cancelación gratuita hasta el final del {date}.",
      "room.refundsUntil": "{rooms}: reembolso hasta el final del {date}.",
      "room.freeEnded": "{rooms}: la cancelación gratuita ha terminado.",
      "room.noRefund": "{rooms}: ya no hay reembolso.",
      "room.nonRefundable": "{rooms}: no reembolsable.",
      "room.lateBooking": "{rooms}: sin cancelación gratuita.",
    },
  },
  fr: {
    dates: "fr-FR",
    subject: (reference) => `Réservation confirmée - ${reference}`,
    greeting: (name) => (name ? `Bonjour ${name},` : "Bonjour,"),
    confirmed: (property) =>
      property
        ? `Votre réservation à ${property} est confirmée.`
        : "Votre réservation est confirmée.",
    stay: (from, to) => `Séjour : du ${from} au ${to}`,
    closing: "Nous avons hâte de vous accueillir !",
    line: (label, value) => `${label} : ${value}`,
    labels: {
      total: "Total",
      paidByCard: "Payé par carte",
      dueAtHotel: "À régler à l'hôtel",
      balance: "Reste à payer",
      paymentMethod: "Mode de paiement",
      guests: "Voyageurs",
      rooms: "Chambres",
      accommodation: "Hébergement",
      withOffer: "Inclus avec votre offre",
      addons: "Suppléments",
      specialRequests: "Demandes particulières",
      cancellation: "Annulation",
      reference: "Référence de réservation",
      where: "Où vous logerez",
      arrivalDirections: "Accès",
      maps: "Ouvrir dans Google Maps",
    },
    payment: {
      card: "Carte",
      creditCard: "Carte de crédit",
      payAtProperty: "Payer sur place",
      bankTransfer: "Virement bancaire",
      cash: "Espèces",
      manualCard: "Carte",
      paypal: "PayPal",
      xendit: "QRIS / E-Wallet / Virement bancaire",
      other: "Autre",
    },
    party: party("adulte", "adultes", "enfant", "enfants"),
    noAddons: "Aucun",
    theProperty: "L’établissement",
    room: "Chambre",
    area: (area) =>
      area
        ? `Sur la page de réservation, seul le secteur était indiqué : ${area}.`
        : "Sur la page de réservation, seul le secteur était indiqué.",
    exactAddress: "L’adresse ci-dessus est l’adresse exacte.",
    exactSpot: "Le lien ci-dessous indique l’endroit exact.",
    days: (count) => `${count} ${count === 1 ? "jour" : "jours"}`,
    requestReceived: {
      subject: (reference) => `Demande de réservation reçue - ${reference}`,
      lead: (property) =>
        property
          ? `Nous avons bien reçu votre demande de réservation pour ${property}.`
          : "Nous avons bien reçu votre demande de réservation.",
      next: "Nous examinons votre demande et vous répondrons dès que possible.",
    },
    requestAccepted: {
      subject: (reference) => `Demande de réservation acceptée - ${reference}`,
      lead: (property) =>
        property
          ? `Nous avons accepté votre demande de réservation pour ${property}.`
          : "Nous avons accepté votre demande de réservation.",
      confirmedNow: "Votre réservation est désormais confirmée.",
    },
    canceled: {
      subject: (reference) => `Réservation annulée - ${reference}`,
      byGuest: (property) =>
        property
          ? `Vous avez annulé votre réservation à ${property}.`
          : "Vous avez annulé votre réservation.",
      byHotel: (property) =>
        property
          ? `Nous avons annulé votre réservation à ${property}.`
          : "Nous avons annulé votre réservation.",
    },
    updated: {
      subject: (reference) => `Réservation modifiée - ${reference}`,
      lead: (property) =>
        property
          ? `Nous avons modifié votre réservation à ${property}.`
          : "Nous avons modifié votre réservation.",
    },
    messageFromUs: "Message de notre part",
    refundLine: {
      fullRefund: "Vous recevrez un remboursement intégral de {amount}.",
      partialRefund: "Vous recevrez un remboursement partiel de {amount} ({percentage} %).",
      noRefund: "Aucun remboursement ne sera effectué pour cette annulation.",
      noPaymentToRefund: "Aucun paiement n’a été encaissé, il n’y a donc rien à rembourser.",
      unpaidCancellationFee:
        "Aucun paiement n’a été encaissé, il n’y a donc rien à rembourser. Selon les conditions de votre réservation, l’établissement peut facturer des frais d’annulation de {amount}.",
    },
    declined: {
      subject: (reference) => `Votre demande de réservation - ${reference}`,
      lead: (p) =>
        `Nous n’avons pas pu accepter votre demande de réservation pour ${p ?? "l’établissement"}.`,
      cardHoldReleased: "L'autorisation de prélèvement sur votre carte a été levée.",
    },
    pending: {
      subject: (reference) => `Votre chambre est réservée en attente de paiement - ${reference}`,
      leadBank: (p) =>
        `Nous avons réservé votre chambre à ${p ?? "l’établissement"} en attendant votre virement bancaire.`,
      leadPaypal: (p) =>
        `Nous avons réservé votre chambre à ${p ?? "l’établissement"} en attendant votre paiement PayPal.`,
      amountDue: "Montant à payer",
      paypalTo: (email) => `Veuillez l’envoyer par PayPal à ${email}.`,
      deadline: "Date limite de paiement",
      addReference: "Veuillez indiquer votre référence de réservation lors du paiement",
      confirmsOnArrival:
        "L’hôtel confirme votre réservation dès réception de votre paiement. S’il ne nous parvient pas avant la date limite, la réservation expire et la chambre est libérée.",
    },
    reminder: {
      subject: (reference) => `Rappel : votre virement bancaire est attendu - ${reference}`,
      lead: (p) =>
        `Votre chambre à ${p ?? "l’établissement"} est toujours réservée, mais nous n’avons pas encore reçu votre virement bancaire.`,
      makeSure:
        "Veillez à ce que votre virement parvienne à l’hôtel avant la date limite : cela peut prendre quelques jours. S’il n’arrive pas à temps, la réservation expire.",
      contactIfLate: (p) =>
        `Si votre virement risque d’arriver en retard, veuillez contacter ${p ?? "l’établissement"}.`,
    },
    expired: {
      subject: (reference) => `Réservation expirée - ${reference}`,
      lead: (p) => `Votre réservation à ${p ?? "l’établissement"} a expiré.`,
      noPayment:
        "Nous n’avons pas reçu votre paiement avant la date limite, la chambre n’est donc plus réservée.",
      alreadySent: (p) =>
        `Si vous avez déjà effectué le paiement, veuillez contacter ${p ?? "l’établissement"}.`,
      nothingCharged: "Rien n’a été débité.",
    },
    extrasConfirmed: {
      subject: (reference) => `Vos suppléments sont confirmés - ${reference}`,
      lead: (p) =>
        `Nous avons confirmé vos suppléments pour votre séjour à ${p ?? "l’établissement"} :`,
      payAtHotel: (total) => `Vous payez ${total} à l’hôtel. Rien n’a été débité.`,
    },
    extrasDeclined: {
      subject: (reference) => `Au sujet de vos suppléments - ${reference}`,
      lead: (p, extras, count) =>
        `Nous ne pouvons pas proposer ${count === 1 ? "ce supplément" : "ces suppléments"} pour votre séjour à ${p ?? "l’établissement"} : ${extras}. Rien n’a été débité.`,
    },
    deadlineSoon: "dès que possible",
    bank: {
      title: "Coordonnées pour le virement",
      accountHolder: "Titulaire du compte",
      bank: "Banque",
      iban: "IBAN",
      accountNumber: "Numéro de compte",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Annulation gratuite jusqu’à la fin du {date}, heure locale de l’hôtel.",
      freeUntilAfter: "Si vous annulez après cette date, vous payez le montant total ({amount}).",
      refundsUntil: "Remboursement jusqu’à la fin du {date}, heure locale de l’hôtel.",
      refundsUntilAfter:
        "Le remboursement dépend de la date d’annulation. Si vous annulez après cette date, vous payez le montant total ({amount}).",
      freeEnded: "L’annulation gratuite s’est terminée le {date}.",
      noRefund: "Un remboursement était possible jusqu’au {date}.",
      nonRefundable: "Non remboursable.",
      lateBooking:
        "Pas d’annulation gratuite : réservation effectuée moins de {days} avant l’arrivée.",
      payFull: "Si vous annulez ou ne venez pas, vous payez le montant total ({amount}).",
      rooms: "Les conditions d’annulation varient selon la chambre.",
      "room.freeUntil": "{rooms} : annulation gratuite jusqu’à la fin du {date}.",
      "room.refundsUntil": "{rooms} : remboursement jusqu’à la fin du {date}.",
      "room.freeEnded": "{rooms} : l’annulation gratuite est terminée.",
      "room.noRefund": "{rooms} : plus aucun remboursement possible.",
      "room.nonRefundable": "{rooms} : non remboursable.",
      "room.lateBooking": "{rooms} : pas d’annulation gratuite.",
    },
  },
  id: {
    dates: "id-ID",
    subject: (reference) => `Pemesanan dikonfirmasi - ${reference}`,
    greeting: (name) => (name ? `Halo ${name},` : "Halo,"),
    confirmed: (property) =>
      property
        ? `Pemesanan Anda di ${property} telah dikonfirmasi.`
        : "Pemesanan Anda telah dikonfirmasi.",
    stay: (from, to) => `Masa inap: ${from} hingga ${to}`,
    closing: "Kami menantikan kedatangan Anda!",
    line: colon,
    labels: {
      total: "Total",
      paidByCard: "Dibayar dengan kartu",
      dueAtHotel: "Bayar di hotel",
      balance: "Sisa yang harus dibayar",
      paymentMethod: "Metode pembayaran",
      guests: "Tamu",
      rooms: "Jumlah kamar",
      accommodation: "Akomodasi",
      withOffer: "Termasuk dalam penawaran Anda",
      addons: "Tambahan",
      specialRequests: "Permintaan khusus",
      cancellation: "Pembatalan",
      reference: "Referensi pemesanan",
      where: "Tempat Anda menginap",
      arrivalDirections: "Petunjuk kedatangan",
      maps: "Buka di Google Maps",
    },
    payment: {
      card: "Kartu",
      creditCard: "Kartu kredit",
      payAtProperty: "Bayar di hotel",
      bankTransfer: "Transfer bank",
      cash: "Tunai",
      manualCard: "Kartu",
      paypal: "PayPal",
      xendit: "QRIS / E-Wallet / Transfer Bank",
      other: "Lainnya",
    },
    party: (adults, children) => `${adults} dewasa${children > 0 ? `, ${children} anak` : ""}`,
    noAddons: "Tidak ada",
    theProperty: "Properti",
    room: "Kamar",
    area: (area) =>
      area
        ? `Di halaman pemesanan, hanya areanya yang ditampilkan: ${area}.`
        : "Di halaman pemesanan, hanya areanya yang ditampilkan.",
    exactAddress: "Alamat di atas adalah alamat persisnya.",
    exactSpot: "Tautan di bawah menunjukkan titik persisnya.",
    days: (count) => `${count} hari`,
    requestReceived: {
      subject: (reference) => `Permintaan pemesanan terkirim - ${reference}`,
      lead: (property) =>
        property
          ? `Permintaan pemesanan Anda di ${property} telah sampai kepada kami.`
          : "Permintaan pemesanan Anda telah sampai kepada kami.",
      next: "Kami akan meninjaunya dan memberi tahu Anda secepatnya.",
    },
    requestAccepted: {
      subject: (reference) => `Permintaan pemesanan disetujui - ${reference}`,
      lead: (property) =>
        property
          ? `Kami telah menyetujui permintaan pemesanan Anda di ${property}.`
          : "Kami telah menyetujui permintaan pemesanan Anda.",
      confirmedNow: "Pemesanan Anda kini telah dikonfirmasi.",
    },
    canceled: {
      subject: (reference) => `Pemesanan dibatalkan - ${reference}`,
      byGuest: (property) =>
        property
          ? `Anda telah membatalkan pemesanan di ${property}.`
          : "Anda telah membatalkan pemesanan Anda.",
      byHotel: (property) =>
        property
          ? `Kami telah membatalkan pemesanan Anda di ${property}.`
          : "Kami telah membatalkan pemesanan Anda.",
    },
    updated: {
      subject: (reference) => `Pemesanan diubah - ${reference}`,
      lead: (property) =>
        property
          ? `Kami telah mengubah pemesanan Anda di ${property}.`
          : "Kami telah mengubah pemesanan Anda.",
    },
    messageFromUs: "Pesan dari kami",
    refundLine: {
      fullRefund: "Anda akan menerima pengembalian dana penuh sebesar {amount}.",
      partialRefund:
        "Anda akan menerima pengembalian dana sebagian sebesar {amount} ({percentage}%).",
      noRefund: "Tidak ada pengembalian dana untuk pembatalan ini.",
      noPaymentToRefund:
        "Tidak ada pembayaran yang dibebankan, jadi tidak ada yang perlu dikembalikan.",
      unpaidCancellationFee:
        "Tidak ada pembayaran yang dibebankan, jadi tidak ada yang perlu dikembalikan. Sesuai ketentuan pemesanan Anda, properti dapat mengenakan biaya pembatalan sebesar {amount}.",
    },
    declined: {
      subject: (reference) => `Kabar tentang permintaan pemesanan Anda - ${reference}`,
      lead: (p) =>
        `Mohon maaf, kami tidak dapat menyetujui permintaan pemesanan Anda di ${p ?? "properti kami"}.`,
      cardHoldReleased: "Otorisasi pada kartu Anda telah dilepaskan.",
    },
    pending: {
      subject: (reference) => `Kamar Anda ditahan sambil menunggu pembayaran - ${reference}`,
      leadBank: (p) =>
        `Kami telah menahan kamar Anda di ${p ?? "properti kami"} sambil menunggu transfer bank Anda.`,
      leadPaypal: (p) =>
        `Kami telah menahan kamar Anda di ${p ?? "properti kami"} sambil menunggu pembayaran PayPal Anda.`,
      amountDue: "Jumlah yang harus dibayar",
      paypalTo: (email) => `Silakan kirim pembayaran melalui PayPal ke ${email}.`,
      deadline: "Batas waktu pembayaran",
      addReference: "Mohon cantumkan referensi pemesanan Anda pada keterangan pembayaran",
      confirmsOnArrival:
        "Hotel akan mengonfirmasi pemesanan Anda setelah pembayaran Anda masuk. Jika pembayaran tidak masuk sebelum batas waktu, pemesanan kedaluwarsa dan kamar dilepaskan.",
    },
    reminder: {
      subject: (reference) => `Pengingat: transfer bank Anda jatuh tempo - ${reference}`,
      lead: (p) =>
        `Kamar Anda di ${p ?? "properti kami"} masih ditahan, tetapi kami belum menerima transfer bank Anda.`,
      makeSure:
        "Pastikan transfer Anda sampai ke hotel sebelum batas waktu: transfer bank bisa memakan waktu beberapa hari. Jika belum masuk sampai batas waktu, pemesanan kedaluwarsa.",
      contactIfLate: (p) =>
        `Jika transfer Anda mungkin terlambat, silakan hubungi ${p ?? "properti kami"}.`,
    },
    expired: {
      subject: (reference) => `Pemesanan kedaluwarsa - ${reference}`,
      lead: (p) => `Pemesanan Anda di ${p ?? "properti kami"} telah kedaluwarsa.`,
      noPayment:
        "Pembayaran Anda tidak masuk sebelum batas waktu, sehingga kamar tidak lagi ditahan.",
      alreadySent: (p) => `Jika Anda sudah membayar, silakan hubungi ${p ?? "properti kami"}.`,
      nothingCharged: "Tidak ada biaya yang dibebankan.",
    },
    extrasConfirmed: {
      subject: (reference) => `Tambahan Anda telah dikonfirmasi - ${reference}`,
      lead: (p) =>
        `Kami telah mengonfirmasi tambahan untuk masa inap Anda di ${p ?? "properti kami"}:`,
      payAtHotel: (total) =>
        `Anda membayar ${total} di hotel. Tidak ada biaya yang dibebankan sekarang.`,
    },
    extrasDeclined: {
      subject: (reference) => `Tentang tambahan Anda - ${reference}`,
      // Indonesian says "tambahan ini" for one extra and for several.
      lead: (p, extras) =>
        `Mohon maaf, kami tidak dapat menyediakan tambahan ini untuk masa inap Anda di ${p ?? "properti kami"}: ${extras}. Tidak ada biaya yang dibebankan.`,
    },
    deadlineSoon: "secepatnya",
    bank: {
      title: "Rincian transfer bank",
      accountHolder: "Nama pemilik rekening",
      bank: "Bank",
      iban: "IBAN",
      accountNumber: "Nomor rekening",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Pembatalan gratis hingga akhir {date}, waktu setempat hotel.",
      freeUntilAfter: "Jika Anda membatalkan setelah itu, Anda membayar jumlah penuh ({amount}).",
      refundsUntil: "Pengembalian dana hingga akhir {date}, waktu setempat hotel.",
      refundsUntilAfter:
        "Jumlah yang dikembalikan tergantung kapan Anda membatalkan. Jika Anda membatalkan setelah itu, Anda membayar jumlah penuh ({amount}).",
      freeEnded: "Pembatalan gratis berakhir pada {date}.",
      noRefund: "Batas waktu pengembalian dana berakhir pada {date}.",
      nonRefundable: "Dana tidak dapat dikembalikan.",
      lateBooking: "Tidak ada pembatalan gratis: dipesan kurang dari {days} sebelum kedatangan.",
      payFull: "Jika Anda membatalkan atau tidak datang, Anda membayar jumlah penuh ({amount}).",
      rooms: "Kamar Anda memiliki ketentuan pembatalan yang berbeda.",
      "room.freeUntil": "{rooms}: pembatalan gratis hingga akhir {date}.",
      "room.refundsUntil": "{rooms}: pengembalian dana hingga akhir {date}.",
      "room.freeEnded": "{rooms}: pembatalan gratis telah berakhir.",
      "room.noRefund": "{rooms}: tidak ada pengembalian dana lagi.",
      "room.nonRefundable": "{rooms}: dana tidak dapat dikembalikan.",
      "room.lateBooking": "{rooms}: tidak ada pembatalan gratis.",
    },
  },
  nl: {
    dates: "nl-NL",
    subject: (reference) => `Boeking bevestigd - ${reference}`,
    greeting: (name) => (name ? `Beste ${name},` : "Beste gast,"),
    confirmed: (property) =>
      property ? `Uw boeking bij ${property} is bevestigd.` : "Uw boeking is bevestigd.",
    stay: (from, to) => `Verblijf: ${from} tot ${to}`,
    closing: "We kijken uit naar uw komst!",
    line: colon,
    labels: {
      total: "Totaal",
      paidByCard: "Betaald met kaart",
      dueAtHotel: "Te betalen in het hotel",
      balance: "Nog te betalen",
      paymentMethod: "Betaalwijze",
      guests: "Gasten",
      rooms: "Aantal kamers",
      accommodation: "Accommodatie",
      withOffer: "Inbegrepen bij uw aanbieding",
      addons: "Extra’s",
      specialRequests: "Speciale verzoeken",
      cancellation: "Annuleren",
      reference: "Boekingsnummer",
      where: "Waar u verblijft",
      arrivalDirections: "Routebeschrijving",
      maps: "Openen in Google Maps",
    },
    payment: {
      card: "Kaart",
      creditCard: "Creditcard",
      payAtProperty: "Betalen in het hotel",
      bankTransfer: "Bankoverschrijving",
      cash: "Contant",
      manualCard: "Kaart",
      paypal: "PayPal",
      xendit: "QRIS / e-wallet / bankoverschrijving",
      other: "Anders",
    },
    party: party("volwassene", "volwassenen", "kind", "kinderen"),
    noAddons: "Geen",
    theProperty: "De accommodatie",
    room: "Kamer",
    area: (area) =>
      area
        ? `Op de boekingspagina stond alleen het gebied: ${area}.`
        : "Op de boekingspagina stond alleen het gebied.",
    exactAddress: "Hierboven staat het exacte adres.",
    exactSpot: "De link hieronder toont de exacte plek.",
    days: (count) => `${count} ${count === 1 ? "dag" : "dagen"}`,
    requestReceived: {
      subject: (reference) => `Boekingsaanvraag ontvangen - ${reference}`,
      lead: (property) =>
        property
          ? `We hebben uw boekingsaanvraag bij ${property} ontvangen.`
          : "We hebben uw boekingsaanvraag ontvangen.",
      next: "We bekijken uw aanvraag en laten u zo snel mogelijk iets weten.",
    },
    requestAccepted: {
      subject: (reference) => `Boekingsaanvraag geaccepteerd - ${reference}`,
      lead: (property) =>
        property
          ? `We hebben uw boekingsaanvraag bij ${property} geaccepteerd.`
          : "We hebben uw boekingsaanvraag geaccepteerd.",
      confirmedNow: "Uw boeking is nu bevestigd.",
    },
    canceled: {
      subject: (reference) => `Boeking geannuleerd - ${reference}`,
      byGuest: (property) =>
        property
          ? `U hebt uw boeking bij ${property} geannuleerd.`
          : "U hebt uw boeking geannuleerd.",
      byHotel: (property) =>
        property
          ? `We hebben uw boeking bij ${property} geannuleerd.`
          : "We hebben uw boeking geannuleerd.",
    },
    updated: {
      subject: (reference) => `Boeking gewijzigd - ${reference}`,
      lead: (property) =>
        property
          ? `We hebben uw boeking bij ${property} gewijzigd.`
          : "We hebben uw boeking gewijzigd.",
    },
    messageFromUs: "Bericht van ons",
    refundLine: {
      fullRefund: "U krijgt het volledige bedrag van {amount} terug.",
      partialRefund: "U krijgt een deel terug: {amount} ({percentage}%).",
      noRefund: "Bij deze annulering krijgt u niets terugbetaald.",
      noPaymentToRefund: "Er is niets betaald, dus er valt niets terug te betalen.",
      unpaidCancellationFee:
        "Er is niets betaald, dus er valt niets terug te betalen. Volgens uw boekingsvoorwaarden kan de accommodatie {amount} annuleringskosten in rekening brengen.",
    },
    declined: {
      subject: (reference) => `Over uw boekingsaanvraag - ${reference}`,
      lead: (p) =>
        `We konden uw boekingsaanvraag bij ${p ?? "onze accommodatie"} helaas niet accepteren.`,
      cardHoldReleased: "Een eventueel gereserveerd bedrag op uw kaart is vrijgegeven.",
    },
    pending: {
      subject: (reference) => `Uw kamer is gereserveerd in afwachting van betaling - ${reference}`,
      leadBank: (p) =>
        `We hebben uw kamer bij ${p ?? "onze accommodatie"} gereserveerd in afwachting van uw bankoverschrijving.`,
      leadPaypal: (p) =>
        `We hebben uw kamer bij ${p ?? "onze accommodatie"} gereserveerd in afwachting van uw PayPal-betaling.`,
      amountDue: "Te betalen bedrag",
      paypalTo: (email) => `Maak het bedrag via PayPal over naar ${email}.`,
      deadline: "Uiterste betaaldatum",
      addReference: "Vermeld uw boekingsnummer bij de betaling",
      confirmsOnArrival:
        "Het hotel bevestigt uw boeking zodra uw betaling binnen is. Ontvangen we die niet vóór de uiterste datum, dan vervalt de boeking en komt de kamer weer vrij.",
    },
    reminder: {
      subject: (reference) =>
        `Herinnering: uw bankoverschrijving moet nog binnenkomen - ${reference}`,
      lead: (p) =>
        `Uw kamer bij ${p ?? "onze accommodatie"} is nog gereserveerd, maar we hebben uw bankoverschrijving nog niet ontvangen.`,
      makeSure:
        "Zorg dat het bedrag vóór de uiterste datum bij het hotel is: een overschrijving kan enkele dagen duren. Komt het niet op tijd binnen, dan vervalt de boeking.",
      contactIfLate: (p) =>
        `Komt uw overschrijving mogelijk te laat binnen? Neem dan contact op met ${p ?? "onze accommodatie"}.`,
    },
    expired: {
      subject: (reference) => `Boeking verlopen - ${reference}`,
      lead: (p) => `Uw boeking bij ${p ?? "onze accommodatie"} is verlopen.`,
      noPayment:
        "We hebben uw betaling niet vóór de uiterste datum ontvangen, dus de kamer is niet meer gereserveerd.",
      alreadySent: (p) =>
        `Hebt u het geld al overgemaakt? Neem dan contact op met ${p ?? "onze accommodatie"}.`,
      nothingCharged: "Er is niets afgeschreven.",
    },
    extrasConfirmed: {
      subject: (reference) => `Uw extra’s zijn bevestigd - ${reference}`,
      lead: (p) =>
        `We hebben uw extra’s voor uw verblijf bij ${p ?? "onze accommodatie"} bevestigd:`,
      payAtHotel: (total) => `U betaalt ${total} in het hotel. Er is niets afgeschreven.`,
    },
    extrasDeclined: {
      subject: (reference) => `Over uw extra’s - ${reference}`,
      lead: (p, extras, count) =>
        `${count === 1 ? "Deze extra" : "Deze extra’s"} kunnen we helaas niet aanbieden voor uw verblijf bij ${p ?? "onze accommodatie"}: ${extras}. Er is niets afgeschreven.`,
    },
    deadlineSoon: "zo snel mogelijk",
    bank: {
      title: "Gegevens voor de overschrijving",
      accountHolder: "Rekeninghouder",
      bank: "Bank",
      iban: "IBAN",
      accountNumber: "Rekeningnummer",
      swift: "SWIFT/BIC",
    },
    cancelLine: {
      freeUntil: "Gratis annuleren tot en met {date} (lokale tijd van het hotel).",
      freeUntilAfter: "Als u daarna annuleert, betaalt u het volledige bedrag ({amount}).",
      refundsUntil: "Terugbetaling mogelijk tot en met {date} (lokale tijd van het hotel).",
      refundsUntilAfter:
        "Hoeveel u terugkrijgt, hangt af van wanneer u annuleert. Als u daarna annuleert, betaalt u het volledige bedrag ({amount}).",
      freeEnded: "Gratis annuleren kon tot en met {date}.",
      noRefund: "Terugbetaling was mogelijk tot en met {date}.",
      nonRefundable: "Niet-restitueerbaar.",
      lateBooking: "Gratis annuleren is niet mogelijk: minder dan {days} voor aankomst geboekt.",
      payFull: "Als u annuleert of niet komt, betaalt u het volledige bedrag ({amount}).",
      rooms: "De annuleringsvoorwaarden verschillen per kamer.",
      "room.freeUntil": "{rooms}: gratis annuleren tot en met {date}.",
      "room.refundsUntil": "{rooms}: terugbetaling mogelijk tot en met {date}.",
      "room.freeEnded": "{rooms}: gratis annuleren is niet meer mogelijk.",
      "room.noRefund": "{rooms}: geen terugbetaling meer mogelijk.",
      "room.nonRefundable": "{rooms}: niet-restitueerbaar.",
      "room.lateBooking": "{rooms}: gratis annuleren is niet mogelijk.",
    },
  },
};
