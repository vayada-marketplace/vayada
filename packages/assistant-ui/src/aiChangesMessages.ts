import { assistantMessagesFor, type ChangeMessages } from "./assistantMessages";

/**
 * Settings › AI changes (VAY-2559, decision 254): everything AI did or asked to do in the hotel,
 * newest first, with Undo on each change that can still be undone. English and German; every
 * other language shows English until it is translated.
 */
export type AiChangesMessages = {
  title: string;
  intro: string;
  show: string;
  all: string;
  undoable: string;
  waiting: string;
  /** The phone's shorter "Waiting for an answer". */
  waitingShort: string;
  whose: string;
  everyone: string;
  onlyMine: string;
  column: { when: string; change: string; for: string; from: string; status: string };
  you: string;
  someone: string;
  askAi: string;
  aiApp: string;
  noTitle: string;
  today: string;
  yesterday: string;
  status: {
    needsAnswer: string;
    onlyAnswers: string;
    onlyTheyAnswer: string;
    running: string;
    done: string;
    undone: string;
    /** Under "Undone" for a price change some of whose prices stayed (VAY-2641). */
    pricesStayed: string;
    redone: string;
    declinedMine: string;
    declined: string;
    expired: string;
    changed: string;
    notAllowed: string;
    stopped: string;
    failed: string;
    unsure: string;
  };
  /** Undo's short notes for a row (the card says more). */
  undoShort: { changed: string; failed: string; unsure: string; tooLate: string };
  /** Redo's, the same (VAY-2559). */
  redoShort: { changed: string; failed: string; unsure: string; tooLate: string };
  empty: string;
  emptyFiltered: string;
  more: string;
  loadError: string;
  retry: string;
  off: string;
  loading: string;
  /** The card's words for the Undo button and its problems. */
  change: ChangeMessages;
};

type Words = Omit<AiChangesMessages, "change">;

const english: Words = {
  title: "AI changes",
  intro:
    "What AI did or asked to do in this hotel. Undo works for 7 days, or until the nights have passed.",
  show: "Show",
  all: "All",
  undoable: "Can be undone",
  waiting: "Waiting for an answer",
  waitingShort: "Waiting",
  whose: "Whose changes",
  everyone: "Everyone",
  onlyMine: "Only mine",
  column: { when: "When", change: "Change", for: "For", from: "From", status: "Status" },
  you: "You",
  someone: "Someone else",
  askAi: "Ask AI",
  aiApp: "AI app",
  noTitle: "A change that can't be shown right now",
  today: "Today {time}",
  yesterday: "Yesterday {time}",
  status: {
    needsAnswer: "Waiting for an answer",
    onlyAnswers: "Only {name} can answer",
    onlyTheyAnswer: "Only the person the AI asked can answer",
    running: "Being made",
    done: "Done",
    undone: "Undone {time}",
    pricesStayed: "{count} stayed: changed since",
    redone: "Redone {time}",
    declinedMine: "Not done: you said no",
    declined: "Not done: the answer was no",
    expired: "Not done: nobody answered",
    changed: "Not done: changed since",
    notAllowed: "Not done: not allowed",
    stopped: "Stopped",
    failed: "Couldn't finish",
    unsure: "Not sure it happened",
  },
  undoShort: {
    changed: "Not undone: changed since",
    failed: "Couldn't undo. Try again.",
    unsure: "Not sure it was undone. Check it in vayada.",
    tooLate: "Too late to undo",
  },
  redoShort: {
    changed: "Not redone: changed since",
    failed: "Couldn't redo. Try again.",
    unsure: "Not sure it was redone. Check it in vayada.",
    tooLate: "Too late to redo",
  },
  empty: "No AI changes yet. When AI changes something in this hotel, or asks to, it shows here.",
  emptyFiltered: "Nothing to show here.",
  more: "Show more",
  loadError: "AI changes can't be shown right now.",
  retry: "Try again",
  off: "AI changes aren't on for this account.",
  loading: "Loading...",
};

const german: Words = {
  title: "KI-Änderungen",
  intro:
    "Was KI in diesem Hotel getan hat oder tun wollte. Rückgängig geht 7 Tage lang oder bis die Nächte vorbei sind.",
  show: "Anzeigen",
  all: "Alle",
  undoable: "Rückgängig möglich",
  waiting: "Wartet auf Antwort",
  waitingShort: "Wartet",
  whose: "Wessen Änderungen",
  everyone: "Alle Personen",
  onlyMine: "Nur meine",
  column: { when: "Wann", change: "Änderung", for: "Für", from: "Von", status: "Status" },
  you: "Sie",
  someone: "Jemand anderes",
  askAi: "KI fragen",
  aiApp: "KI-App",
  noTitle: "Eine Änderung, die gerade nicht angezeigt werden kann",
  today: "Heute {time}",
  yesterday: "Gestern {time}",
  status: {
    needsAnswer: "Wartet auf Antwort",
    onlyAnswers: "Nur {name} kann antworten",
    onlyTheyAnswer: "Nur die Person, die die KI gefragt hat, kann antworten",
    running: "Wird ausgeführt",
    done: "Erledigt",
    undone: "Rückgängig gemacht {time}",
    pricesStayed: "{count} geblieben: inzwischen geändert",
    redone: "Wiederholt {time}",
    declinedMine: "Nicht ausgeführt: Sie haben Nein gesagt",
    declined: "Nicht ausgeführt: die Antwort war Nein",
    expired: "Nicht ausgeführt: niemand hat geantwortet",
    changed: "Nicht ausgeführt: hat sich inzwischen geändert",
    notAllowed: "Nicht ausgeführt: nicht erlaubt",
    stopped: "Gestoppt",
    failed: "Konnte nicht abgeschlossen werden",
    unsure: "Unklar, ob es geklappt hat",
  },
  undoShort: {
    changed: "Nicht rückgängig gemacht: hat sich inzwischen geändert",
    failed: "Konnte nicht rückgängig gemacht werden. Nochmal versuchen.",
    unsure: "Unklar, ob es rückgängig gemacht wurde. Prüfen Sie es in vayada.",
    tooLate: "Zu spät zum Rückgängigmachen",
  },
  redoShort: {
    changed: "Nicht wiederholt: hat sich inzwischen geändert",
    failed: "Konnte nicht wiederholt werden. Nochmal versuchen.",
    unsure: "Unklar, ob es wiederholt wurde. Prüfen Sie es in vayada.",
    tooLate: "Zu spät zum Wiederholen",
  },
  empty:
    "Noch keine KI-Änderungen. Wenn KI in diesem Hotel etwas ändert oder darum bittet, steht es hier.",
  emptyFiltered: "Hier gibt es nichts anzuzeigen.",
  more: "Mehr anzeigen",
  loadError: "KI-Änderungen können gerade nicht angezeigt werden.",
  retry: "Nochmal versuchen",
  off: "KI-Änderungen sind für dieses Konto nicht eingeschaltet.",
  loading: "Wird geladen...",
};

/** German for "de", English for everything else, as the panel's own words. */
export function aiChangesMessagesFor(locale: string): AiChangesMessages {
  const words = locale.toLowerCase().startsWith("de") ? german : english;
  return { ...words, change: assistantMessagesFor(locale).change };
}
