// LAWOSS nápad 88: interaktívne karty v chate (tlačidlá ďalších krokov, formulár namiesto otázok).
export const chatCardsSk = {
  "lawoss.chat_cards.next_title": "Ďalšie kroky",
  "lawoss.chat_cards.next_hint": "Klik vloží text do správy. Pošlete ho vy.",
  "lawoss.chat_cards.past": "Návrh z predchádzajúcej odpovede",
  "lawoss.chat_cards.inserted": "Vložené do správy",
  "lawoss.chat_cards.form_badge": "Chýbajúce údaje",
  "lawoss.chat_cards.form_hint": "Odpovede sa vložia do správy. Nič sa nikam nezapisuje.",
  "lawoss.chat_cards.form_submit": "Vložiť do správy",
  "lawoss.chat_cards.form_required": "povinné",
  "lawoss.chat_cards.form_choose": "Vyberte…",
  "lawoss.chat_cards.form_unanswered": "neuvedené",
} as const;

export const chatCardsCs: Record<keyof typeof chatCardsSk, string> = {
  "lawoss.chat_cards.next_title": "Další kroky",
  "lawoss.chat_cards.next_hint": "Klik vloží text do zprávy. Odešlete ji vy.",
  "lawoss.chat_cards.past": "Návrh z předchozí odpovědi",
  "lawoss.chat_cards.inserted": "Vloženo do zprávy",
  "lawoss.chat_cards.form_badge": "Chybějící údaje",
  "lawoss.chat_cards.form_hint": "Odpovědi se vloží do zprávy. Nic se nikam nezapisuje.",
  "lawoss.chat_cards.form_submit": "Vložit do zprávy",
  "lawoss.chat_cards.form_required": "povinné",
  "lawoss.chat_cards.form_choose": "Vyberte…",
  "lawoss.chat_cards.form_unanswered": "neuvedeno",
};

export const chatCardsEn: Record<keyof typeof chatCardsSk, string> = {
  "lawoss.chat_cards.next_title": "Next steps",
  "lawoss.chat_cards.next_hint": "A click puts the text in your message. You send it.",
  "lawoss.chat_cards.past": "Suggested in an earlier answer",
  "lawoss.chat_cards.inserted": "Added to your message",
  "lawoss.chat_cards.form_badge": "Missing details",
  "lawoss.chat_cards.form_hint": "Your answers go into your message. Nothing is saved anywhere.",
  "lawoss.chat_cards.form_submit": "Add to message",
  "lawoss.chat_cards.form_required": "required",
  "lawoss.chat_cards.form_choose": "Choose…",
  "lawoss.chat_cards.form_unanswered": "not given",
};

export const chatCardsDe: Record<keyof typeof chatCardsSk, string> = {
  "lawoss.chat_cards.next_title": "Nächste Schritte",
  "lawoss.chat_cards.next_hint": "Ein Klick fügt den Text in Ihre Nachricht ein. Senden müssen Sie selbst.",
  "lawoss.chat_cards.past": "Vorschlag aus einer früheren Antwort",
  "lawoss.chat_cards.inserted": "In die Nachricht eingefügt",
  "lawoss.chat_cards.form_badge": "Fehlende Angaben",
  "lawoss.chat_cards.form_hint": "Ihre Antworten werden in die Nachricht eingefügt. Nichts wird gespeichert.",
  "lawoss.chat_cards.form_submit": "In Nachricht einfügen",
  "lawoss.chat_cards.form_required": "Pflichtfeld",
  "lawoss.chat_cards.form_choose": "Auswählen…",
  "lawoss.chat_cards.form_unanswered": "nicht angegeben",
};
