import type { CommentaryJurisdiction } from "@legalwork/types/open-commentary";

export interface BootstrapCatalogSeed {
  repo: string;
  jurisdiction: CommentaryJurisdiction;
  lawNumber: string;
  shortCode: string;
  title: string;
  description: string;
  url: string;
  defaultBranch: string;
  updatedAt: string;
  defaultPinned: boolean;
}

/**
 * Výchozí připnuté hlavní CZ a SK kodexy (ověřeno proti `repos.json` v open-commentary).
 * Zaručují okamžité spuštění čtečky i v offline režimu před prvním síťovým syncem.
 */
export const DEFAULT_PINNED_CODICES: readonly BootstrapCatalogSeed[] = [
  {
    repo: "Komentar-OZ-89-2012",
    jurisdiction: "cz",
    lawNumber: "89/2012 Sb.",
    shortCode: "OZ",
    title: "Občanský zákoník",
    description: "Komentář k občanskému zákoníku (zákon č. 89/2012 Sb.) — kapitoly 00–29 (§ 1–3081)",
    url: "https://github.com/LexaurinTheDog/Komentar-OZ-89-2012",
    defaultBranch: "main",
    updatedAt: "2026-09-23T11:00:34Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-OSR-99-1963",
    jurisdiction: "cz",
    lawNumber: "99/1963 Sb.",
    shortCode: "OSŘ",
    title: "Občanský soudní řád",
    description: "Systematický komentář k zákonu č. 99/1963 Sb., občanský soudní řád",
    url: "https://github.com/LexaurinTheDog/Komentar-OSR-99-1963",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:59:27Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-TZ-40-2009",
    jurisdiction: "cz",
    lawNumber: "40/2009 Sb.",
    shortCode: "TZ",
    title: "Trestní zákoník",
    description: "Odborný komentář k zákonu č. 40/2009 Sb., trestní zákoník (421 paragrafů)",
    url: "https://github.com/LexaurinTheDog/Komentar-TZ-40-2009",
    defaultBranch: "main",
    updatedAt: "2026-09-23T11:01:46Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-TR-141-1961",
    jurisdiction: "cz",
    lawNumber: "141/1961 Sb.",
    shortCode: "TŘ",
    title: "Trestní řád",
    description: "Komplexní komentář k trestnímu řádu (zákon č. 141/1961 Sb.)",
    url: "https://github.com/LexaurinTheDog/Komentar-TR-141-1961",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:59:27Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-ZOK-90-2012",
    jurisdiction: "cz",
    lawNumber: "90/2012 Sb.",
    shortCode: "ZOK",
    title: "Zákon o obchodních korporacích",
    description: "Komentář k zákonu č. 90/2012 Sb. o obchodních korporacích (ZOK)",
    url: "https://github.com/LexaurinTheDog/Komentar-ZOK-90-2012",
    defaultBranch: "main",
    updatedAt: "2026-09-23T11:00:04Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-ZP-262-2006",
    jurisdiction: "cz",
    lawNumber: "262/2006 Sb.",
    shortCode: "ZP",
    title: "Zákoník práce",
    description: "Odborný komentář k zákonu č. 262/2006 Sb., zákoník práce (430 paragrafů)",
    url: "https://github.com/LexaurinTheDog/Komentar-ZP-262-2006",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:59:29Z",
    defaultPinned: true,
  },
  {
    repo: "komentar-insolvencni-zakon-182-2006",
    jurisdiction: "cz",
    lawNumber: "182/2006 Sb.",
    shortCode: "IZ",
    title: "Insolvenční zákon",
    description: "Komentář k zákonu č. 182/2006 Sb., insolvenční zákon (482 paragrafů)",
    url: "https://github.com/LexaurinTheDog/komentar-insolvencni-zakon-182-2006",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:59:24Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SR-500-2004",
    jurisdiction: "cz",
    lawNumber: "500/2004 Sb.",
    shortCode: "SŘ",
    title: "Správní řád",
    description: "Komentář k zákonu č. 500/2004 Sb., správní řád (184 paragrafů)",
    url: "https://github.com/LexaurinTheDog/Komentar-SR-500-2004",
    defaultBranch: "main",
    updatedAt: "2026-09-23T11:00:06Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-OZ-40-1964",
    jurisdiction: "sk",
    lawNumber: "40/1964 Zb.",
    shortCode: "OZ SK",
    title: "Občiansky zákonník",
    description: "Odborný komentár k zákonu č. 40/1964 Zb., Občiansky zákonník",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-OZ-40-1964",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:56:01Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-OBZ-513-1991",
    jurisdiction: "sk",
    lawNumber: "513/1991 Zb.",
    shortCode: "OBZ",
    title: "Obchodný zákonník",
    description: "Odborný komentár k zákonu č. 513/1991 Zb., Obchodný zákonník",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-OBZ-513-1991",
    defaultBranch: "main",
    updatedAt: "2026-09-23T10:55:59Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-TZ-300-2005",
    jurisdiction: "sk",
    lawNumber: "300/2005 Z. z.",
    shortCode: "TZ SK",
    title: "Trestný zákon",
    description: "Odborný komentár k zákonu č. 300/2005 Z. z., Trestný zákon",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-TZ-300-2005",
    defaultBranch: "master",
    updatedAt: "2026-09-23T10:59:27Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-TP-301-2005",
    jurisdiction: "sk",
    lawNumber: "301/2005 Z. z.",
    shortCode: "TP SK",
    title: "Trestný poriadok",
    description: "Odborný komentár k zákonu č. 301/2005 Z. z., Trestný poriadok",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-TP-301-2005",
    defaultBranch: "master",
    updatedAt: "2026-09-23T10:58:11Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-CSP-160-2015",
    jurisdiction: "sk",
    lawNumber: "160/2015 Z. z.",
    shortCode: "CSP",
    title: "Civilný sporový poriadok",
    description: "Odborný komentár k zákonu č. 160/2015 Z. z., Civilný sporový poriadok",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-CSP-160-2015",
    defaultBranch: "master",
    updatedAt: "2026-09-23T10:58:13Z",
    defaultPinned: true,
  },
  {
    repo: "Komentar-SK-ZP-311-2001",
    jurisdiction: "sk",
    lawNumber: "311/2001 Z. z.",
    shortCode: "ZP SK",
    title: "Zákonník práce",
    description: "Odborný komentár k zákonu č. 311/2001 Z. z., Zákonník práce",
    url: "https://github.com/LexaurinTheDog/Komentar-SK-ZP-311-2001",
    defaultBranch: "master",
    updatedAt: "2026-09-23T16:57:29Z",
    defaultPinned: true,
  },
];

export const DEFAULT_PINNED_MAP: ReadonlyMap<string, BootstrapCatalogSeed> = new Map(
  DEFAULT_PINNED_CODICES.map((item) => [item.repo, item]),
);
