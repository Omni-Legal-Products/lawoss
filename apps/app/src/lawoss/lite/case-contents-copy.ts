import type { Language } from "@/i18n";
import type { DayBasis } from "./case-contents-model";

type Copy = {
  title: string; note: string; newest: string; oldest: string; search: string; undated: string; more: string; less: string; refresh: string;
  reading: string; failed: string; empty: string; noMatch: string; page: string; openAt: string; conflict: string; conflictTitle: string;
  basis: Record<DayBasis, string>;
};

export const caseContentsCopy: Record<Language, Copy> = {
  sk: {
    title: "Obsah spisu", note: "Podľa dátumu listiny. Dátum bez ✓ je návrh na overenie.", newest: "Od najnovších", oldest: "Od najstarších", search: "Hľadať v obsahu spisu",
    undated: "Bez dátumu listiny", more: "Zobraziť všetky ({count})", less: "Zobraziť menej", refresh: "Obnoviť z disku",
    reading: "Čítam dokumenty prípadu…", failed: "Obsah spisu sa nepodarilo prečítať.", empty: "V priečinku prípadu zatiaľ nie sú dokumenty.", noMatch: "Nič sa nenašlo.",
    page: "s. {page}", openAt: "Otvoriť {name} na strane {page}", conflict: "Overiť dátum", conflictTitle: "Zdroje uvádzajú rôzne dátumy: {days}",
    basis: { verified: "✓ overený dátum", record: "dátum zo záznamu", mail: "dátum odoslania", text: "dátum z textu", name: "dátum z názvu" },
  },
  cs: {
    title: "Obsah spisu", note: "Podle data listiny. Datum bez ✓ je návrh k ověření.", newest: "Od nejnovějších", oldest: "Od nejstarších", search: "Hledat v obsahu spisu",
    undated: "Bez data listiny", more: "Zobrazit všechny ({count})", less: "Zobrazit méně", refresh: "Obnovit z disku",
    reading: "Čtu dokumenty případu…", failed: "Obsah spisu se nepodařilo přečíst.", empty: "Ve složce případu zatím nejsou dokumenty.", noMatch: "Nic se nenašlo.",
    page: "s. {page}", openAt: "Otevřít {name} na straně {page}", conflict: "Ověřit datum", conflictTitle: "Zdroje uvádějí různá data: {days}",
    basis: { verified: "✓ ověřené datum", record: "datum ze záznamu", mail: "datum odeslání", text: "datum z textu", name: "datum z názvu" },
  },
  en: {
    title: "Case file contents", note: "By document date. A date without ✓ is a suggestion to verify.", newest: "Newest first", oldest: "Oldest first", search: "Search the case file",
    undated: "No document date", more: "Show all ({count})", less: "Show less", refresh: "Refresh from disk",
    reading: "Reading the case documents…", failed: "The case file contents couldn't be read.", empty: "There are no documents in the case folder yet.", noMatch: "Nothing found.",
    page: "p. {page}", openAt: "Open {name} at page {page}", conflict: "Check the date", conflictTitle: "Sources give different dates: {days}",
    basis: { verified: "✓ verified date", record: "date from a record", mail: "date sent", text: "date from the text", name: "date from the name" },
  },
  de: {
    title: "Akteninhalt", note: "Nach Dokumentdatum. Ein Datum ohne ✓ ist ein Vorschlag zur Prüfung.", newest: "Neueste zuerst", oldest: "Älteste zuerst", search: "Akteninhalt durchsuchen",
    undated: "Ohne Dokumentdatum", more: "Alle anzeigen ({count})", less: "Weniger anzeigen", refresh: "Vom Datenträger aktualisieren",
    reading: "Dokumente des Falls werden gelesen…", failed: "Der Akteninhalt konnte nicht gelesen werden.", empty: "Im Fallordner liegen noch keine Dokumente.", noMatch: "Nichts gefunden.",
    page: "S. {page}", openAt: "{name} auf Seite {page} öffnen", conflict: "Datum prüfen", conflictTitle: "Die Quellen nennen verschiedene Daten: {days}",
    basis: { verified: "✓ geprüftes Datum", record: "Datum aus einem Eintrag", mail: "Sendedatum", text: "Datum aus dem Text", name: "Datum aus dem Namen" },
  },
};

export const pageLabel = (page: number, locale: Language) => caseContentsCopy[locale].page.replace("{page}", String(page));
