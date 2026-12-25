/**
 * Čo sa inštaluje do workspace: SKILL.md (text pre agenta) + okf.js (CLI ako
 * jeden súbor, priložený ako resource). Obidve žijú v repe forku; sem sa
 * dostávajú cez Vite `?raw`, takže inštalácia nepotrebuje sieť.
 */
import { currentLocale, type Language } from "@/i18n";
import skillMarkdown from "../../../../../lawoss/skills/novy-spis/SKILL.md?raw";
import skillMarkdownCs from "../../../../../lawoss/skills/novy-spis/SKILL.cs.md?raw";
import namingSkillMarkdown from "../../../../../lawoss/skills/usporiadaj-spis/SKILL.md?raw";
import triageSkillMarkdown from "../../../../../lawoss/skills/roztried-spis/SKILL.md?raw";
import triageSkillMarkdownCs from "../../../../../lawoss/skills/roztried-spis/SKILL.cs.md?raw";
import okfCli from "../../../../../lawoss/okf/bundle/okf.js?raw";
import pamatSkillMarkdown from "../../../../../lawoss/okf-pamat/SKILL.md?raw";
import okfMemoryCli from "../../../../../lawoss/okf-pamat/bundle/okf-memory.js?raw";
import vystupSkillMarkdown from "../../../../../lawoss/skills/vystup-dokumentu/SKILL.md?raw";
import postprocessScript from "../../../../../lawoss/skills/vystup-dokumentu/postprocess_docx.py?raw";

import { NOVY_SPIS_SKILL_NAME, OKF_PAMAT_SKILL_NAME, VYSTUP_SKILL_NAME } from "./skill-names";

export { NOVY_SPIS_SKILL_NAME, OKF_PAMAT_SKILL_NAME, VYSTUP_SKILL_NAME };
export const OKF_CLI_RESOURCE_NAME = "okf.js";
/** CLI druhého skillu (pamäť spisu), ktorý sa inštaluje spolu s novým spisom. */
export const OKF_MEMORY_CLI_RESOURCE_NAME = "okf-memory.js";

/** SKILL.md bez frontmatteru — server si frontmatter skladá sám z name/description. */
export function skillBody(markdown: string = skillMarkdown): { description: string; content: string } {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(markdown);
  const front = match?.[1] ?? "";
  const description = /^description:\s*(.*)$/m.exec(front)?.[1]?.trim() ?? "";
  return { description, content: (match?.[2] ?? markdown).trim() + "\n" };
}

/** /novy-spis in the UI language: Czech UI gets the Czech text; commands and flags are identical. */
export function novySpisSkillBody(locale: Language = currentLocale()): { description: string; content: string } {
  return skillBody(locale === "cs" ? skillMarkdownCs : skillMarkdown);
}

export function okfCliSource(): string {
  return okfCli;
}

/**
 * Český popis /okf-pamat pre ponuku „/“ a výber skillov (overenie alfy 12, 14. 11. 2026: popis bol po anglicky).
 * Telo skillu je pre agenta a ostáva jedno (slovenské); spúšťače sú rovnaké ako v SKILL.md.
 */
export const OKF_PAMAT_DESCRIPTION_CS = "Použijte při čtení nebo zápisu paměti případu ve spisu OKF nebo v prostoru s výslovným .lawoss/memory-profile.json — zaznamenání faktů, rozhodnutí, lhůt, subjektů, poznatků a právních zdrojů a jejich promítnutí do _STATUS.md. Spouštěče (CZ) — \"zapiš do paměti\", \"co víme o spisu\", \"aktualizuj _STATUS\", \"zkontroluj paměť spisu\", \"povyš poznatek\"; (SK) — \"zapíš do pamäte\", \"čo vieme o spise\", \"aktualizuj _STATUS\", \"skontroluj pamäť spisu\", \"povýš poznatok\"; (EN) — \"matter memory\", \"case memory\", \"record decision\".";

export function pamatSkillBody(locale: Language = currentLocale()): { description: string; content: string } {
  const body = skillBody(pamatSkillMarkdown);
  return locale === "cs" ? { ...body, description: OKF_PAMAT_DESCRIPTION_CS } : body;
}

export function okfMemoryCliSource(): string {
  return okfMemoryCli;
}

export const USPORIADAJ_SPIS_SKILL_NAME = "usporiadaj-spis";
export function usporiadajSpisSkillBody(): { description: string; content: string } {
  return skillBody(namingSkillMarkdown);
}

/** Roztriedenie dokumentov v skúšobnom klone; česká appka dostane český text, príkazy sú rovnaké. */
export const ROZTRIED_SPIS_SKILL_NAME = "roztried-spis";
export function roztriedSpisSkillBody(locale: Language = currentLocale()): { description: string; content: string } {
  return skillBody(locale === "cs" ? triageSkillMarkdownCs : triageSkillMarkdown);
}

// Vyhotovení dokumentu: návrh → .docx podle šablony kanceláře → PDF z téhož .docx.

export const POSTPROCESS_RESOURCE_NAME = "postprocess_docx.py";
export function vystupSkillBody(): { description: string; content: string } {
  return skillBody(vystupSkillMarkdown);
}
export function postprocessSource(): string {
  return postprocessScript;
}
