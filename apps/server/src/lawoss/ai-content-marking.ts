/**
 * LAWOSS: strojovo čitateľné označenie obsahu vytvoreného AI (nariadenie (EÚ) 2024/1689, čl. 50 ods. 2).
 *
 * Minimálne a nerušivé riešenie (rozhodnutie MČ 2. 12. 2026): advokát v dokumente nič nové nevidí. Nový súbor
 * z `create_file` nesie označenie len v metadátach:
 * - `.docx`: vlastné vlastnosti dokumentu (`docProps/custom.xml`), Word ich ukazuje len v Rozšírených vlastnostiach;
 * - `.md`: jeden komentár HTML na konci súboru, ktorý sa pri zobrazení Markdownu nevykreslí;
 * - `.txt`: čistý text nemá miesto na metadáta bez zmeny viditeľného obsahu, preto ostáva bez označenia
 *   (výnimka „pokiaľ je to technicky možné“, popísaná v `docs/lawoss-ai-oznacovanie-obsahu.md`).
 *
 * Typ zdroja používa slovník IPTC Digital Source Type, ktorý čítajú aj nástroje C2PA. Označenie je deterministické
 * (žiadny čas ani model), aby schválenie viazané na SHA-256 bajtov platilo pri pláne aj vykonaní.
 */

/** IPTC NewsCodes: content created by a trained algorithmic model (generative AI). */
export const AI_DIGITAL_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
export const AI_GENERATOR = "LAWOSS";
export const AI_LEGAL_BASIS = "Regulation (EU) 2024/1689, Article 50(2)";

/** Custom document properties of a generated Word file, in the order they are written. */
export const DOCX_AI_PROPERTIES: readonly (readonly [name: string, value: string | boolean])[] = [
  ["AIGenerated", true],
  ["AIGenerator", AI_GENERATOR],
  ["DigitalSourceType", AI_DIGITAL_SOURCE_TYPE],
  ["AILegalBasis", AI_LEGAL_BASIS],
];

/** The comment `markMarkdown` appends; a Markdown viewer does not render it. */
export const MARKDOWN_AI_MARKER = `<!-- lawoss:ai-generated generator="${AI_GENERATOR}" digital-source-type="${AI_DIGITAL_SOURCE_TYPE}" basis="${AI_LEGAL_BASIS}" -->`;

/** Markdown text with the marker as its last line; text that already carries it is returned unchanged. */
export function markMarkdown(text: string): string {
  if (text.includes("<!-- lawoss:ai-generated ")) return text;
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${MARKDOWN_AI_MARKER}\n`;
}
