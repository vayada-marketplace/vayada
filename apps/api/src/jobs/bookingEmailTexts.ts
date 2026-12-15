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
