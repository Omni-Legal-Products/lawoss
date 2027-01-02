/**
 * Skutočné porovnanie znenia z komentára s textom z primárneho prameňa.
 * Stav „verified“ zo servera znamená len to, že sa text podarilo stiahnuť; zhodu určuje až toto porovnanie.
 */
export type WordingDiffSegment = {
  kind: "same" | "removed" | "added";
  text: string;
  /** Segment sa začína interpunkciou a píše sa bez medzery za predchádzajúcim. */
  glued: boolean;
};

export type WordingDiff = {
  identical: boolean;
  /** Počet súvislých zmenených miest (odstránené a pridané vedľa seba sú jedno miesto). */
  changes: number;
  segments: WordingDiffSegment[];
};

const MAX_CELLS = 4_000_000;

/**
 * Číslo so zátvorkou je značka poznámky pod čiarou („predpisu, 5)“), alebo patrí zneniu („(§ 5 ods. 1 písm. a) a § 12
 * ods. 2)“)? Keď sa to nedá rozhodnúť, ostáva v texte: zbytočne ukázaný rozdiel je lepší než falošná zhoda.
 */
function isFootnoteMark(text: string, offset: number): boolean {
  const before = text.slice(0, offset);
  const open = before.lastIndexOf("(");
  if (open < 0) return true;
  const inner = before.slice(open + 1);
  // „(1)“ a „(a)“ sú uzavreté; „a)“ či „2)“ neskôr v zátvorke môže byť len označenie písmena alebo odseku.
  if (/^\s*(?:\d{1,3}\p{L}?|\p{L})\s?\)/u.test(inner)) return true;
  if (inner.replace(/(?<![\p{L}\p{N}])(?:\p{L}{1,2}|\d{1,3}\p{L}?)\s?\)/gu, "").includes(")")) return true;
  return inner.includes(")") && /\p{L}["']?[.,;:]$/u.test(before);
}

/** Text na porovnanie: bez markdownu, nadpisu ustanovenia, značiek poznámok pod čiarou a rozdielov v medzerách. */
export function normalizeWording(text: string, provisionLabel?: string): string {
  let out = text
    .replace(/ /g, " ")
    .replace(/^\s*>+\s?/gm, "")
    .replace(/\*\*|__|(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "")
    .replace(/[„“”]/g, '"')
    .replace(/[‚‘’]/g, "'")
    .replace(/(?<![\p{L}\p{N}])\d{1,3}[a-z]?\s?\)/gu, (mark, offset: number, all: string) => isFootnoteMark(all, offset) ? " " : mark)
    .replace(/\s+/g, " ")
    .trim();
  const label = provisionLabel?.replace(/\s+/g, " ").trim();
  if (label && out.startsWith(label)) out = out.slice(label.length).trim();
  return out;
}

const GLUE = "\u0001";

/** Slová a koncová interpunkcia zvlášť, aby doplnená čiarka neoznačila celé slovo za zmenené. */
function tokenize(text: string): string[] {
  return text.split(" ").flatMap((word) => {
    const match = /^(.*?[\p{L}\p{N})\]"'])([.,;:!?]+)$/u.exec(word);
    return match ? [match[1], ...[...match[2]].map((mark) => GLUE + mark)] : [word];
  });
}

export function diffWording(
  commentaryText: string | null | undefined,
  officialText: string | null | undefined,
  provisionLabel?: string,
): WordingDiff | null {
  if (!commentaryText?.trim() || !officialText?.trim()) return null;
  const a = tokenize(normalizeWording(commentaryText, provisionLabel));
  const b = tokenize(normalizeWording(officialText, provisionLabel));

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const raw: WordingDiffSegment[] = [];
  const push = (kind: WordingDiffSegment["kind"], word: string) => {
    const last = raw[raw.length - 1];
    const glued = word.startsWith(GLUE);
    const text = glued ? word.slice(GLUE.length) : word;
    if (last?.kind === kind) last.text += glued ? text : ` ${text}`;
    else raw.push({ kind, text, glued });
  };
  for (let i = 0; i < start; i++) push("same", a[i]);

  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i++) push("removed", a[i]);
    for (let j = start; j < endB; j++) push("added", b[j]);
  } else if (n > 0 || m > 0) {
    const width = m + 1;
    const lcs = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * width + j] =
          a[start + i] === b[start + j]
            ? lcs[(i + 1) * width + j + 1] + 1
            : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        push("same", a[start + i]);
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
        push("removed", a[start + i++]);
      } else {
        push("added", b[start + j++]);
      }
    }
  }
  for (let i = endA; i < a.length; i++) push("same", a[i]);

  let changes = 0;
  raw.forEach((seg, index) => {
    if (seg.kind !== "same" && (index === 0 || raw[index - 1].kind === "same")) changes++;
  });
  return { identical: changes === 0, changes, segments: raw };
}
