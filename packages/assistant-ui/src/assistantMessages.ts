/**
 * The panel's words (VAY-2519), as on the approved Paper boards (VAY-2517). English and German;
 * every other language the apps offer shows English until it is translated. {placeholders} are
 * filled by `fill`.
 */
export type AssistantMessages = {
  launcher: string;
  title: string;
  aiLabel: string;
  newChat: string;
  yourChats: string;
  close: string;
  back: string;
  noChats: string;
  showMore: string;
  greeting: string;
  greetingNoName: string;
  intro: string;
  tryLabel: string;
  suggestions: [string, string, string, string];
  placeholder: string;
  send: string;
  stop: string;
  disclaimer: string;
  thinking: string;
  toolRunning: string;
  toolDone: string;
  toolFailed: string;
  toolSkipped: string;
  /** By tool name; `failed` when the tool's own words say more than toolFailed. */
  tools: Record<string, { running: string; done: string; failed?: string }>;
  stopped: string;
  allowanceEnded: string;
  cutOffTitle: string;
  cutOffBody: string;
  askAgain: string;
  endedEarly: string;
  reloaded: string;
  readOnlyTitle: string;
  readOnlyBody: string;
  readOnlyTooLong: string;
  startNewChat: string;
  readOnlyPlaceholder: string;
  busyTitle: string;
  busyBody: string;
  restartingTitle: string;
  restartingBody: string;
  dailyLimitTitle: string;
  dailyLimitBody: string;
  tryAgain: string;
  offTitle: string;
  offBody: string;
  offPlaceholder: string;
  allowanceTitle: string;
  allowanceBody: string;
  allowancePlaceholder: string;
  contactVayada: string;
  failedTitle: string;
  failedBody: string;
  notFound: string;
  loadFailed: string;
  /** A change past the limits AI changes keep (VAY-2527): no card, each limit listed. */
  refusedTitle: string;
  refusedIntro: string;
  refusedByHand: string;
  /** The same for a promo code, whose limits Booking Admin › Promos names. */
  promoRefusedTitle: string;
  promoRefusedIntro: string;
  promoRefusedByHand: string;
  openPromos: string;
  /** vayada's Yes/No card for a change the AI asked for (VAY-2524), boards 03, 04 and 07. */
  change: ChangeMessages;
};

export type ChangeMessages = {
  needsAnswer: string;
  answerBy: string;
  whatElse: string;
  no: string;
  footnote: string;
  running: string;
  done: string;
  doneBody: string;
  declined: string;
  declinedBody: string;
  expired: string;
  expiredBody: string;
  changed: string;
  changedBody: string;
  notAllowed: string;
  notAllowedBody: string;
  stopped: string;
  stoppedBody: string;
  failed: string;
  failedBody: string;
  unsure: string;
  unsureBody: string;
  askAgain: string;
  loading: string;
  unavailable: string;
  /** Read refused: the change is another of the person's accounts'. */
  otherAccount: string;
  /** Read refused: someone else's change. */
  notYours: string;
  gone: string;
  answerFailed: string;
  answerUnknown: string;
  waiting: string;
  until: string;
  show: string;
  /** Undo of a done change (VAY-2559): one tap, it runs at once. */
  undo: string;
  undoUntil: string;
  /** Under Undo (and Redo) of a change to what can be booked (VAY-2642). */
  undoBookingsNote: string;
  redoBookingsNote: string;
  undoing: string;
  undone: string;
  /** A bulk price change's table of every price (VAY-2526). */
  seeAllPrices: string;
  seeOnePrice: string;
  hidePrices: string;
  roomPricesChange: string;
  roomPriceChangesOne: string;
  night: string;
  /** The table B column of nights in a row (VAY-2641). */
  nights: string;
  keptOwnPrice: string;
  keptClosed: string;
  keptGuestPricing: string;
  keptSamePrice: string;
  keptCellOwnPrice: string;
  keptCellClosed: string;
  keptCellGuestPricing: string;
  keptCellSamePrice: string;
  undoneBody: string;
  undoChanged: string;
  undoFailed: string;
  undoUnsure: string;
  undoTooLate: string;
  undoUnknown: string;
  undoNotAllowed: string;
  undoImpersonated: string;
  /**
   * Undo of a bulk price change (VAY-2641 design page §2): what it puts back, the charges
   * statement the press gives, and after it how many came back and which stayed.
   */
  undoPricesNote: string;
  undoMinStaysNote: string;
  undoChargesStatement: string;
  undonePricesAll: string;
  undonePricesSome: string;
  /** The same when exactly one stayed as someone set it. */
  undonePricesKeptOne: string;
  undonePriceOne: string;
  undoneMinStayOne: string;
  pricesNoun: string;
  minStaysNoun: string;
  pricesAndMinStaysNoun: string;
  pricesNoRedo: string;
  seeKept: string;
  hideKept: string;
  seeKeptOne: string;
  hideKeptOne: string;
  keptRoom: string;
  keptRate: string;
  keptNow: string;
  keptMinStay: string;
  keptMinStayOne: string;
  keptMore: string;
  undoPricesChanged: string;
  undoPricesUnsure: string;
  /** Redo of an undone change (VAY-2559): the Undo of the undo, once, one tap. */
  redo: string;
  redoing: string;
  redone: string;
  redoneBody: string;
  redoChanged: string;
  redoFailed: string;
  redoUnsure: string;
  redoTooLate: string;
  redoUnknown: string;
  redoNotAllowed: string;
  redoImpersonated: string;
};

export const assistantEnglish: AssistantMessages = {
  launcher: "Ask AI",
  title: "Assistant",
  aiLabel: "AI",
  newChat: "New chat",
  yourChats: "Your chats",
  close: "Close",
  back: "Back",
  noChats: "No chats yet for {property}.",
  showMore: "Show more",
  greeting: "Hi {name}, what do you need?",
  greetingNoName: "What do you need?",
  intro:
    "Ask about bookings, rooms, prices or guests at {property}. I can also draft replies. If I want to change something, I ask you first.",
  tryLabel: "Try",
  suggestions: [
    "What arrives today?",
    "Who still has to pay before arrival this week?",
    "Why can't guests book the Garden Suite on 6 March?",
    "How full are we in January compared with last year?",
  ],
  placeholder: "Ask anything about {property}...",
  send: "Send",
  stop: "Stop",
  disclaimer: "AI can make mistakes. It sees only what you can see in vayada.",
  thinking: "Thinking...",
  toolRunning: "Looking something up...",
  toolDone: "Looked something up",
  toolFailed: "Couldn't look this up",
  toolSkipped: "Didn't get to this",
  tools: {
    properties_list: {
      running: "Looking at your properties...",
      done: "Looked at your properties",
    },
    rooms_list: { running: "Looking at the rooms...", done: "Looked at the rooms" },
    calendar_days: { running: "Looking at the calendar...", done: "Looked at the calendar" },
    promo_code_create: {
      running: "Asking to make the promo code...",
      done: "Asked to make the promo code",
      failed: "Couldn't make the promo code",
    },
    // VAY-2560: a cancel always asks first; a refused ask makes no card.
    booking_cancel: {
      running: "Asking to cancel the booking...",
      done: "Asked to cancel the booking",
      failed: "Couldn't ask to cancel the booking",
    },
    booking_dates_change: {
      running: "Asking to change the dates...",
      done: "Asked to change the dates",
      failed: "Couldn't ask to change the dates",
    },
    booking_page_publish: {
      running: "Asking to publish the booking page...",
      done: "Asked to publish the booking page",
      failed: "Couldn't ask to publish the booking page",
    },
  },
  stopped: "You stopped this answer.",
  allowanceEnded: "Not answered: the AI allowance was used up.",
  cutOffTitle: "This answer was cut off",
  cutOffBody:
    "vayada restarted while the AI was writing. Nothing was changed. Above is what it had looked at.",
  askAgain: "Ask again",
  endedEarly: "The AI stopped before finishing this answer.",
  reloaded:
    "The connection dropped, so we reloaded this chat from vayada. You see everything that was saved.",
  readOnlyTitle: "This chat can't continue",
  readOnlyBody:
    "vayada was updated or your access changed, so this chat is read-only now. Start a new chat to keep going.",
  readOnlyTooLong: "This chat is too long to continue. Start a new chat to keep going.",
  startNewChat: "Start a new chat",
  readOnlyPlaceholder: "Start a new chat to continue",
  busyTitle: "The assistant is busy right now",
  busyBody: "Too many answers are running right now. Try again in a moment.",
  restartingTitle: "vayada is restarting",
  restartingBody: "Ask again in a moment.",
  dailyLimitTitle: "You've asked 50 questions today",
  dailyLimitBody: "That's the most for one day. Ask again tomorrow.",
  tryAgain: "Try again",
  offTitle: "AI is switched off for this account",
  offBody: "You can still read your old chats until they are deleted.",
  offPlaceholder: "AI is switched off",
  allowanceTitle: "Your AI allowance for {month} is used up",
  allowanceBody:
    "The assistant is paused. If you need it before the allowance resets on {resetDate}, ask vayada to raise it. Everything else in vayada works as usual.",
  allowancePlaceholder: "Paused until vayada raises it or {resetDate}",
  contactVayada: "Contact vayada",
  failedTitle: "Something went wrong",
  failedBody: "The AI couldn't answer this time. Nothing was changed. Try again in a moment.",
  notFound: "That chat is gone: chats are deleted 30 days after their last message.",
  loadFailed: "The chat couldn't be loaded. Try again in a moment.",
  refusedTitle: "vayada can't make this change",
  refusedIntro: "Changes made by AI stay inside these limits:",
  refusedByHand: "You can make this change yourself in vayada.",
  promoRefusedTitle: "vayada can't make this code",
  promoRefusedIntro: "Codes made by AI stay inside these limits:",
  promoRefusedByHand: "You can make this code yourself in Booking Admin › Promos.",
  openPromos: "Open Promos",
  change: {
    needsAnswer: "Needs your answer",
    answerBy: "Answer by {time}",
    whatElse: "What else happens",
    no: "No",
    footnote:
      'Written by vayada from the stored change. Only this button makes it; typing "yes" in the chat does nothing.',
    running: "Making the change...",
    done: "Done",
    doneBody: "You said yes at {time}.",
    declined: "Not done",
    declinedBody: "You said no at {time}. Nothing changed.",
    expired: "Expired",
    expiredBody:
      "Nothing changed. If you still want it, ask again and you get a new card with fresh details.",
    changed: "This changed since",
    changedBody: "Nothing changed. Ask me again to see what's possible now.",
    notAllowed: "Not allowed anymore",
    notAllowedBody: "Your role no longer allows this change, so vayada didn't make it.",
    stopped: "Stopped",
    stoppedBody:
      "AI was switched off for this account, or the chat that asked for it is gone, so vayada didn't make this change.",
    failed: "Couldn't finish",
    failedBody:
      "vayada couldn't make this change. Nothing changed. Try again, or make it yourself in vayada.",
    unsure: "Not sure it happened",
    unsureBody:
      "vayada tried several times and can't tell whether this change happened. Check it in vayada before you ask again.",
    askAgain: "Ask again",
    loading: "Loading the change...",
    unavailable: "This change can't be shown right now.",
    otherAccount:
      "This change belongs to another of your vayada accounts. Switch to that account to answer it.",
    notYours: "Only the person the AI asked can answer this change.",
    gone: "Something this change names is gone or hidden from you now, so it can't be answered here.",
    answerFailed: "Your answer didn't get through. Nothing changed. Try again.",
    answerUnknown:
      "We couldn't tell whether your answer got through. Look at this card again in a moment before you answer again.",
    waiting: "Waiting for your answer:",
    until: "until {time}",
    show: "Show",
    undo: "Undo",
    undoUntil: "until {date}",
    undoBookingsNote: "Undo can't take back bookings made on booking sites in the meantime.",
    redoBookingsNote: "Redo can't take back bookings made on booking sites in the meantime.",
    undoing: "Undoing...",
    undone: "Undone",
    seeAllPrices: "See all {count} prices",
    seeOnePrice: "See the price",
    hidePrices: "Hide the prices",
    roomPricesChange: "{changed} of {total} change",
    roomPriceChangesOne: "{changed} of {total} changes",
    night: "Night",
    nights: "Nights",
    keptOwnPrice: "Own price, kept",
    keptClosed: "Closed · stays closed",
    keptGuestPricing: "Priced per guest, kept",
    keptSamePrice: "Stays the same",
    keptCellOwnPrice: "own price",
    keptCellClosed: "closed",
    keptCellGuestPricing: "per guest",
    keptCellSamePrice: "unchanged",
    undoneBody: "Undone at {time}. It's back to how it was before the AI changed it.",
    undoChanged:
      "Not undone. Someone changed this after the AI did, so vayada left it as they set it.",
    undoFailed: "Couldn't undo. Nothing changed. Try again.",
    undoUnsure:
      "vayada can't tell whether this was undone. Check it in vayada and change it there if needed.",
    undoTooLate: "Too late to undo: 7 days have passed, or the nights are over.",
    undoUnknown:
      "We couldn't tell whether this was undone. Look at this card again in a moment before you try again.",
    undoNotAllowed: "Your access doesn't allow undoing this. Nothing changed.",
    undoImpersonated: "You're signed in as someone else. Only they can undo this.",
    undoPricesNote:
      "Undo puts back the prices this change set. A price someone changed since stays as they set it. Guests who booked in the meantime keep the price they booked. Prices have no Redo.",
    undoMinStaysNote:
      "Undo puts back the minimum stays this change set. One someone changed since stays as they set it. Bookings already made stay as they are. Minimum stays have no Redo.",
    undoChargesStatement:
      "By undoing, you confirm these prices include all mandatory taxes and fees.",
    undonePricesAll: "Undone at {time}. All {count} {what} are back to how they were before.",
    undonePricesSome:
      "Undone at {time}. {restored} of {total} {what} are back. {kept} that someone changed since stay as they set them.",
    undonePricesKeptOne:
      "Undone at {time}. {restored} of {total} {what} are back. 1 that someone changed since stays as they set it.",
    undonePriceOne: "Undone at {time}. The price is back to how it was before.",
    undoneMinStayOne: "Undone at {time}. The minimum stay is back to how it was before.",
    pricesNoun: "prices",
    minStaysNoun: "minimum stays",
    pricesAndMinStaysNoun: "prices and minimum stays",
    pricesNoRedo: "Prices have no Redo: ask the AI again if you still want this change.",
    seeKept: "See the {count} that stay",
    hideKept: "Hide the {count} that stay",
    seeKeptOne: "See the one that stays",
    hideKeptOne: "Hide the one that stays",
    keptRoom: "Room",
    keptRate: "Rate",
    keptNow: "Now",
    keptMinStay: "{count} nights min.",
    keptMinStayOne: "1 night min.",
    keptMore: "… {count} more",
    undoPricesChanged:
      "Not undone. Someone changed every one of these prices since, so vayada left them as they set them.",
    undoPricesUnsure:
      "vayada can't tell whether this was undone. Check the prices in Rooms & Rates and change them there if needed.",
    redo: "Redo",
    redoing: "Redoing...",
    redone: "Redone",
    redoneBody: "Redone at {time}. The AI's change is back.",
    redoChanged:
      "Not redone. Someone changed this after it was undone, so vayada left it as they set it.",
    redoFailed: "Couldn't redo. Nothing changed. Try again.",
    redoUnsure:
      "vayada can't tell whether this was redone. Check it in vayada and change it there if needed.",
    redoTooLate: "Too late to redo: 7 days have passed, or the nights are over.",
    redoUnknown:
      "We couldn't tell whether this was redone. Look at this card again in a moment before you try again.",
    redoNotAllowed: "Your access doesn't allow redoing this. Nothing changed.",
    redoImpersonated: "You're signed in as someone else. Only they can redo this.",
  },
};

export const assistantGerman: AssistantMessages = {
  launcher: "KI fragen",
  title: "Assistent",
  aiLabel: "KI",
  newChat: "Neuer Chat",
  yourChats: "Ihre Chats",
  close: "Schließen",
  back: "Zurück",
  noChats: "Noch keine Chats für {property}.",
  showMore: "Mehr anzeigen",
  greeting: "Hallo {name}, was brauchen Sie?",
  greetingNoName: "Was brauchen Sie?",
  intro:
    "Fragen Sie nach Buchungen, Zimmern, Preisen oder Gästen von {property}. Ich kann auch Antworten entwerfen. Wenn ich etwas ändern möchte, frage ich Sie vorher.",
  tryLabel: "Zum Beispiel",
  suggestions: [
    "Wer reist heute an?",
    "Wer muss diese Woche noch vor der Anreise zahlen?",
    "Warum kann die Garden Suite am 6. März nicht gebucht werden?",
    "Wie voll sind wir im Januar im Vergleich zum Vorjahr?",
  ],
  placeholder: "Fragen Sie etwas zu {property}...",
  send: "Senden",
  stop: "Stopp",
  disclaimer: "KI kann Fehler machen. Sie sieht nur, was Sie in vayada sehen dürfen.",
  thinking: "Denkt nach...",
  toolRunning: "Schaut etwas nach...",
  toolDone: "Etwas nachgeschaut",
  toolFailed: "Konnte das nicht nachschauen",
  toolSkipped: "Nicht mehr dazu gekommen",
  tools: {
    properties_list: {
      running: "Schaut Ihre Unterkünfte an...",
      done: "Ihre Unterkünfte angeschaut",
    },
    rooms_list: { running: "Schaut die Zimmer an...", done: "Die Zimmer angeschaut" },
    calendar_days: { running: "Schaut in den Kalender...", done: "In den Kalender geschaut" },
    promo_code_create: {
      running: "Fragt, ob es den Promo-Code anlegen darf...",
      done: "Gefragt, ob es den Promo-Code anlegen darf",
      failed: "Konnte den Promo-Code nicht anlegen",
    },
    booking_cancel: {
      running: "Fragt, ob es die Buchung stornieren darf...",
      done: "Gefragt, ob es die Buchung stornieren darf",
      failed: "Konnte nicht fragen, ob es die Buchung stornieren darf",
    },
    booking_dates_change: {
      running: "Fragt, ob es die Daten ändern darf...",
      done: "Gefragt, ob es die Daten ändern darf",
      failed: "Konnte nicht fragen, ob es die Daten ändern darf",
    },
    booking_page_publish: {
      running: "Fragt, ob es die Buchungsseite veröffentlichen darf...",
      done: "Gefragt, ob es die Buchungsseite veröffentlichen darf",
      failed: "Konnte nicht fragen, ob es die Buchungsseite veröffentlichen darf",
    },
  },
  stopped: "Sie haben diese Antwort gestoppt.",
  allowanceEnded: "Nicht beantwortet: das KI-Kontingent war aufgebraucht.",
  cutOffTitle: "Diese Antwort wurde unterbrochen",
  cutOffBody:
    "vayada wurde neu gestartet, während die KI schrieb. Es wurde nichts geändert. Oben steht, was sie nachgeschaut hatte.",
  askAgain: "Nochmal fragen",
  endedEarly: "Die KI hat vor dem Ende dieser Antwort aufgehört.",
  reloaded:
    "Die Verbindung ist abgebrochen, daher haben wir diesen Chat neu aus vayada geladen. Sie sehen alles, was gespeichert wurde.",
  readOnlyTitle: "Dieser Chat kann nicht weitergehen",
  readOnlyBody:
    "vayada wurde aktualisiert oder Ihre Rechte haben sich geändert, daher ist dieser Chat jetzt nur lesbar. Starten Sie einen neuen Chat, um weiterzumachen.",
  readOnlyTooLong: "Dieser Chat ist zu lang, um weiterzugehen. Starten Sie einen neuen Chat.",
  startNewChat: "Neuen Chat starten",
  readOnlyPlaceholder: "Starten Sie einen neuen Chat, um weiterzumachen",
  busyTitle: "Der Assistent ist gerade beschäftigt",
  busyBody: "Gerade laufen zu viele Antworten. Versuchen Sie es gleich nochmal.",
  restartingTitle: "vayada startet neu",
  restartingBody: "Fragen Sie gleich nochmal.",
  dailyLimitTitle: "Sie haben heute 50 Fragen gestellt",
  dailyLimitBody: "Mehr geht an einem Tag nicht. Fragen Sie morgen wieder.",
  tryAgain: "Nochmal versuchen",
  offTitle: "KI ist für dieses Konto ausgeschaltet",
  offBody: "Ihre bisherigen Chats können Sie weiter lesen, bis sie gelöscht werden.",
  offPlaceholder: "KI ist ausgeschaltet",
  allowanceTitle: "Ihr KI-Kontingent für {month} ist aufgebraucht",
  allowanceBody:
    "Der Assistent pausiert. Wenn Sie ihn vor dem {resetDate} brauchen, bitten Sie vayada, das Kontingent zu erhöhen. Alles andere in vayada funktioniert wie gewohnt.",
  allowancePlaceholder: "Pausiert, bis vayada erhöht oder bis {resetDate}",
  contactVayada: "vayada kontaktieren",
  failedTitle: "Etwas ist schiefgelaufen",
  failedBody:
    "Die KI konnte diesmal nicht antworten. Es wurde nichts geändert. Versuchen Sie es gleich nochmal.",
  notFound: "Dieser Chat ist weg: Chats werden 30 Tage nach der letzten Nachricht gelöscht.",
  loadFailed: "Der Chat konnte nicht geladen werden. Versuchen Sie es gleich nochmal.",
  refusedTitle: "vayada kann diese Änderung nicht machen",
  refusedIntro: "Änderungen durch KI bleiben in diesen Grenzen:",
  refusedByHand: "Sie können diese Änderung selbst in vayada machen.",
  promoRefusedTitle: "vayada kann diesen Code nicht anlegen",
  promoRefusedIntro: "Codes von der KI bleiben in diesen Grenzen:",
  promoRefusedByHand: "Sie können diesen Code selbst in Booking Admin › Promos anlegen.",
  openPromos: "Promos öffnen",
  change: {
    needsAnswer: "Braucht Ihre Antwort",
    answerBy: "Antwort bis {time}",
    whatElse: "Was sonst passiert",
    no: "Nein",
    footnote:
      'Von vayada aus der gespeicherten Änderung geschrieben. Nur dieser Knopf führt sie aus; "ja" im Chat zu schreiben bewirkt nichts.',
    running: "Die Änderung wird ausgeführt...",
    done: "Erledigt",
    doneBody: "Sie haben um {time} Ja gesagt.",
    declined: "Nicht ausgeführt",
    declinedBody: "Sie haben um {time} Nein gesagt. Es wurde nichts geändert.",
    expired: "Abgelaufen",
    expiredBody:
      "Es wurde nichts geändert. Wenn Sie es noch möchten, fragen Sie nochmal und Sie bekommen eine neue Karte mit aktuellen Angaben.",
    changed: "Hat sich inzwischen geändert",
    changedBody:
      "Es wurde nichts geändert. Fragen Sie mich nochmal, um zu sehen, was jetzt möglich ist.",
    notAllowed: "Nicht mehr erlaubt",
    notAllowedBody:
      "Ihre Rolle erlaubt diese Änderung nicht mehr, daher hat vayada sie nicht ausgeführt.",
    stopped: "Gestoppt",
    stoppedBody:
      "KI wurde für dieses Konto ausgeschaltet oder der Chat, der darum bat, ist weg, daher hat vayada diese Änderung nicht ausgeführt.",
    failed: "Konnte nicht abgeschlossen werden",
    failedBody:
      "vayada konnte diese Änderung nicht ausführen. Es wurde nichts geändert. Versuchen Sie es nochmal oder ändern Sie es selbst in vayada.",
    unsure: "Unklar, ob es geklappt hat",
    unsureBody:
      "vayada hat es mehrmals versucht und kann nicht sagen, ob die Änderung ausgeführt wurde. Prüfen Sie es in vayada, bevor Sie nochmal fragen.",
    askAgain: "Nochmal fragen",
    loading: "Die Änderung wird geladen...",
    unavailable: "Diese Änderung kann gerade nicht angezeigt werden.",
    otherAccount:
      "Diese Änderung gehört zu einem anderen Ihrer vayada-Konten. Wechseln Sie zu diesem Konto, um sie zu beantworten.",
    notYours: "Nur die Person, die die KI gefragt hat, kann diese Änderung beantworten.",
    gone: "Etwas, das diese Änderung nennt, ist weg oder für Sie nicht mehr sichtbar, daher kann sie hier nicht beantwortet werden.",
    answerFailed:
      "Ihre Antwort ist nicht angekommen. Es wurde nichts geändert. Versuchen Sie es nochmal.",
    answerUnknown:
      "Wir konnten nicht feststellen, ob Ihre Antwort angekommen ist. Schauen Sie gleich nochmal auf diese Karte, bevor Sie erneut antworten.",
    waiting: "Wartet auf Ihre Antwort:",
    until: "bis {time}",
    show: "Anzeigen",
    undo: "Rückgängig",
    undoUntil: "bis {date}",
    undoBookingsNote:
      "Rückgängig nimmt keine Buchungen zurück, die inzwischen über Buchungsportale eingegangen sind.",
    redoBookingsNote:
      "Wiederholen nimmt keine Buchungen zurück, die inzwischen über Buchungsportale eingegangen sind.",
    undoing: "Wird rückgängig gemacht...",
    undone: "Rückgängig gemacht",
    seeAllPrices: "Alle {count} Preise ansehen",
    seeOnePrice: "Preis ansehen",
    hidePrices: "Preise ausblenden",
    roomPricesChange: "{changed} von {total} ändern sich",
    roomPriceChangesOne: "{changed} von {total} ändert sich",
    night: "Nacht",
    nights: "Nächte",
    keptOwnPrice: "Eigener Preis, bleibt",
    keptClosed: "Geschlossen · bleibt geschlossen",
    keptGuestPricing: "Preis pro Gast, bleibt",
    keptSamePrice: "Bleibt gleich",
    keptCellOwnPrice: "eigener Preis",
    keptCellClosed: "geschlossen",
    keptCellGuestPricing: "pro Gast",
    keptCellSamePrice: "unverändert",
    undoneBody: "Um {time} rückgängig gemacht. Es ist wieder so wie vor der Änderung durch die KI.",
    undoChanged:
      "Nicht rückgängig gemacht. Jemand hat das nach der KI geändert, daher hat vayada es so gelassen.",
    undoFailed:
      "Konnte nicht rückgängig gemacht werden. Es wurde nichts geändert. Versuchen Sie es nochmal.",
    undoUnsure:
      "vayada kann nicht sagen, ob das rückgängig gemacht wurde. Prüfen Sie es in vayada und ändern Sie es dort, falls nötig.",
    undoTooLate: "Zu spät zum Rückgängigmachen: 7 Tage sind vergangen oder die Nächte sind vorbei.",
    undoUnknown:
      "Wir konnten nicht feststellen, ob das rückgängig gemacht wurde. Schauen Sie gleich nochmal auf diese Karte, bevor Sie es erneut versuchen.",
    undoNotAllowed:
      "Ihr Zugang erlaubt es nicht, das rückgängig zu machen. Es wurde nichts geändert.",
    undoImpersonated:
      "Sie sind als jemand anderes angemeldet. Nur diese Person kann das rückgängig machen.",
    undoPricesNote:
      "Rückgängig setzt die Preise zurück, die diese Änderung gesetzt hat. Ein Preis, den jemand seitdem geändert hat, bleibt so, wie er gesetzt wurde. Gäste, die inzwischen gebucht haben, behalten ihren gebuchten Preis. Preise lassen sich nicht wiederholen.",
    undoMinStaysNote:
      "Rückgängig setzt die Mindestaufenthalte zurück, die diese Änderung gesetzt hat. Einer, den jemand seitdem geändert hat, bleibt so, wie er gesetzt wurde. Bestehende Buchungen bleiben, wie sie sind. Mindestaufenthalte lassen sich nicht wiederholen.",
    undoChargesStatement:
      "Mit dem Rückgängigmachen bestätigen Sie, dass diese Preise alle verpflichtenden Steuern und Gebühren enthalten.",
    undonePricesAll: "Um {time} rückgängig gemacht. Alle {count} {what} sind wieder so wie vorher.",
    undonePricesSome:
      "Um {time} rückgängig gemacht. {restored} von {total} {what} sind wieder so wie vorher. {kept}, die jemand seitdem geändert hat, bleiben so, wie sie gesetzt wurden.",
    undonePricesKeptOne:
      "Um {time} rückgängig gemacht. {restored} von {total} {what} sind wieder so wie vorher. Einer, den jemand seitdem geändert hat, bleibt so, wie er gesetzt wurde.",
    undonePriceOne: "Um {time} rückgängig gemacht. Der Preis ist wieder so wie vorher.",
    undoneMinStayOne:
      "Um {time} rückgängig gemacht. Der Mindestaufenthalt ist wieder so wie vorher.",
    pricesNoun: "Preise",
    minStaysNoun: "Mindestaufenthalte",
    pricesAndMinStaysNoun: "Preise und Mindestaufenthalte",
    pricesNoRedo:
      "Preise lassen sich nicht wiederholen: Bitten Sie die KI erneut, wenn Sie diese Änderung weiterhin möchten.",
    seeKept: "Die {count} ansehen, die bleiben",
    hideKept: "Die {count} ausblenden, die bleiben",
    seeKeptOne: "Den einen ansehen, der bleibt",
    hideKeptOne: "Den einen ausblenden, der bleibt",
    keptRoom: "Zimmer",
    keptRate: "Rate",
    keptNow: "Jetzt",
    keptMinStay: "mind. {count} Nächte",
    keptMinStayOne: "mind. 1 Nacht",
    keptMore: "… {count} weitere",
    undoPricesChanged:
      "Nicht rückgängig gemacht. Jemand hat alle diese Preise seitdem geändert, daher hat vayada sie so gelassen.",
    undoPricesUnsure:
      "vayada kann nicht sagen, ob das rückgängig gemacht wurde. Prüfen Sie die Preise unter Zimmer & Preise und ändern Sie sie dort, falls nötig.",
    redo: "Wiederholen",
    redoing: "Wird wiederholt...",
    redone: "Wiederholt",
    redoneBody: "Um {time} wiederholt. Die Änderung der KI gilt wieder.",
    redoChanged:
      "Nicht wiederholt. Jemand hat das nach dem Rückgängigmachen geändert, daher hat vayada es so gelassen.",
    redoFailed:
      "Konnte nicht wiederholt werden. Es wurde nichts geändert. Versuchen Sie es nochmal.",
    redoUnsure:
      "vayada kann nicht sagen, ob das wiederholt wurde. Prüfen Sie es in vayada und ändern Sie es dort, falls nötig.",
    redoTooLate: "Zu spät zum Wiederholen: 7 Tage sind vergangen oder die Nächte sind vorbei.",
    redoUnknown:
      "Wir konnten nicht feststellen, ob das wiederholt wurde. Schauen Sie gleich nochmal auf diese Karte, bevor Sie es erneut versuchen.",
    redoNotAllowed: "Ihr Zugang erlaubt es nicht, das zu wiederholen. Es wurde nichts geändert.",
    redoImpersonated:
      "Sie sind als jemand anderes angemeldet. Nur diese Person kann das wiederholen.",
  },
};

/** German for "de", English for everything else (until more languages are translated). */
export function assistantMessagesFor(locale: string): AssistantMessages {
  return locale.toLowerCase().startsWith("de") ? assistantGerman : assistantEnglish;
}

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/** Dates and times as the panel's language writes them: "09:41", "1 January" / "1. Januar". */
export function dateLocale(locale: string): string {
  return locale.toLowerCase().startsWith("de") ? "de-DE" : "en-GB";
}

/** "December" and "1 January": the month whose allowance is used up and when the next one starts. */
export function allowanceDates(locale: string, now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return {
    month: new Intl.DateTimeFormat(dateLocale(locale), { month: "long" }).format(now),
    resetDate: new Intl.DateTimeFormat(dateLocale(locale), {
      day: "numeric",
      month: "long",
    }).format(next),
  };
}
