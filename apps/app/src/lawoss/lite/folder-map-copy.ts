import type { Language } from "@/i18n";
import type { DocKind } from "./folder-map-model";

/** Tvary podľa počtu: jeden | málo (2 až 4) | veľa. */
type Forms = { one: string; few: string; other: string };
type Copy = {
  kinds: Record<DocKind, string>;
  documents: Forms; cases: Forms;
  title: string; map: string; mapHint: string; root: string; rest: string; all: string;
  kindsTitle: string; kindsNote: string; rhythm: string; rhythmNote: string; latest: string; open: string; noDocs: string;
  coverage: string; reading: string; readingIn: string;
  journey: string; stepFolder: string; stepCases: string; stepProcess: string;
  folderReady: string; folderFailed: string; folderUnknown: string; casesNone: string; casesReview: string;
  processWait: string; processLeft: string; processGo: string;
};

export const folderMapCopy: Record<Language, Copy> = {
  sk: {
    kinds: { contract: "Zmluvy", filing: "Podania", decision: "Rozhodnutia", authority: "Plné moci", finance: "Účty a tabuľky", mail: "E-maily", note: "Poznámky a stanoviská", image: "Skeny a fotky", other: "Ostatné" },
    documents: { one: "dokument", few: "dokumenty", other: "dokumentov" }, cases: { one: "prípad", few: "prípady", other: "prípadov" },
    title: "Priečinok klienta", map: "Mapa priečinka", mapHint: "Kliknutím zúžite prehľad na priečinok", root: "Priamo v priečinku", rest: "Ďalšie priečinky", all: "Celý priečinok",
    kindsTitle: "Čo v ňom je", kindsNote: "Podľa názvov súborov", rhythm: "Ako pribúdali", rhythmNote: "Podľa dátumu v názve, inak podľa zmeny súboru", latest: "Naposledy pribudlo", open: "Otvoriť {name}", noDocs: "V priečinku zatiaľ nie sú dokumenty.",
    coverage: "Prečítaný text", reading: "Čítam priečinok", readingIn: "Čítam {name}",
    journey: "Od priečinka k prehľadu", stepFolder: "Priečinok", stepCases: "Prípady", stepProcess: "Spracovanie",
    folderReady: "Prečítaný", folderFailed: "Nepodarilo sa prečítať", folderUnknown: "Zatiaľ neprečítaný", casesNone: "Navrhne ich AI z obsahu, potvrdíte vy", casesReview: "V evidencii",
    processWait: "Po založení prípadov", processLeft: "Hotové {done} z {total}", processGo: "Spracovať ďalší prípad",
  },
  cs: {
    kinds: { contract: "Smlouvy", filing: "Podání", decision: "Rozhodnutí", authority: "Plné moci", finance: "Účty a tabulky", mail: "E-maily", note: "Poznámky a stanoviska", image: "Skeny a fotky", other: "Ostatní" },
    documents: { one: "dokument", few: "dokumenty", other: "dokumentů" }, cases: { one: "případ", few: "případy", other: "případů" },
    title: "Složka klienta", map: "Mapa složky", mapHint: "Kliknutím zúžíte přehled na složku", root: "Přímo ve složce", rest: "Další složky", all: "Celá složka",
    kindsTitle: "Co v ní je", kindsNote: "Podle názvů souborů", rhythm: "Jak přibývaly", rhythmNote: "Podle data v názvu, jinak podle změny souboru", latest: "Naposledy přibylo", open: "Otevřít {name}", noDocs: "Ve složce zatím nejsou dokumenty.",
    coverage: "Přečtený text", reading: "Čtu složku", readingIn: "Čtu {name}",
    journey: "Od složky k přehledu", stepFolder: "Složka", stepCases: "Případy", stepProcess: "Zpracování",
    folderReady: "Přečtená", folderFailed: "Nepodařilo se přečíst", folderUnknown: "Zatím nepřečtená", casesNone: "Navrhne je AI z obsahu, potvrdíte vy", casesReview: "V evidenci",
    processWait: "Po založení případů", processLeft: "Hotovo {done} z {total}", processGo: "Zpracovat další případ",
  },
  en: {
    kinds: { contract: "Contracts", filing: "Filings", decision: "Decisions", authority: "Powers of attorney", finance: "Accounts and tables", mail: "Emails", note: "Notes and opinions", image: "Scans and photos", other: "Other" },
    documents: { one: "document", few: "documents", other: "documents" }, cases: { one: "case", few: "cases", other: "cases" },
    title: "Client folder", map: "Folder map", mapHint: "Click a folder to narrow the overview", root: "Directly in the folder", rest: "Other folders", all: "Whole folder",
    kindsTitle: "What's inside", kindsNote: "Based on file names", rhythm: "How it grew", rhythmNote: "By the date in the name, otherwise by file change", latest: "Latest documents", open: "Open {name}", noDocs: "There are no documents in the folder yet.",
    coverage: "Text read", reading: "Reading the folder", readingIn: "Reading {name}",
    journey: "From folder to overview", stepFolder: "Folder", stepCases: "Cases", stepProcess: "Processing",
    folderReady: "Read", folderFailed: "Couldn't be read", folderUnknown: "Not read yet", casesNone: "AI proposes them from the content, you confirm", casesReview: "Registered",
    processWait: "Once cases exist", processLeft: "{done} of {total} done", processGo: "Process the next case",
  },
  de: {
    kinds: { contract: "Verträge", filing: "Schriftsätze", decision: "Entscheidungen", authority: "Vollmachten", finance: "Konten und Tabellen", mail: "E-Mails", note: "Notizen und Gutachten", image: "Scans und Fotos", other: "Sonstige" },
    documents: { one: "Dokument", few: "Dokumente", other: "Dokumente" }, cases: { one: "Fall", few: "Fälle", other: "Fälle" },
    title: "Mandantenordner", map: "Ordnerkarte", mapHint: "Klick auf einen Ordner grenzt die Übersicht ein", root: "Direkt im Ordner", rest: "Weitere Ordner", all: "Ganzer Ordner",
    kindsTitle: "Was darin liegt", kindsNote: "Nach Dateinamen", rhythm: "Wie er gewachsen ist", rhythmNote: "Nach Datum im Namen, sonst nach Dateiänderung", latest: "Zuletzt hinzugekommen", open: "{name} öffnen", noDocs: "Im Ordner liegen noch keine Dokumente.",
    coverage: "Gelesener Text", reading: "Ordner wird gelesen", readingIn: "{name} wird gelesen",
    journey: "Vom Ordner zur Übersicht", stepFolder: "Ordner", stepCases: "Fälle", stepProcess: "Verarbeitung",
    folderReady: "Gelesen", folderFailed: "Konnte nicht gelesen werden", folderUnknown: "Noch nicht gelesen", casesNone: "KI schlägt sie aus dem Inhalt vor, Sie bestätigen", casesReview: "Erfasst",
    processWait: "Sobald Fälle angelegt sind", processLeft: "{done} von {total} fertig", processGo: "Nächsten Fall verarbeiten",
  },
};

export function counted(forms: Forms, count: number, locale: Language): string {
  const rule = new Intl.PluralRules(locale).select(count);
  return `${count} ${rule === "one" ? forms.one : rule === "few" ? forms.few : forms.other}`;
}
