/**
 * Dátum listiny z jej vlastného textu. Len jednoznačný zápis miesta a dňa podpisu („V Košiciach dňa 3. marca 2026“,
 * „V Brně dne 3. 3. 2026“, samostatný riadok „Bratislava, 3. 3. 2026“); pri viacerých rôznych dňoch nič, nikdy odhad.
 */
const MONTHS = ["januar|ledna|leden", "februar|unor", "marc|brez(?:en|na)", "april|dub(?:en|na)", "maj|kvet", "jun|cerv(?:en|na)$", "jul|cervenec$|cervence$", "august|srp", "septemb|zari", "oktob|rijn|rijen", "novemb|listopad", "decemb|prosin"].map((m) => new RegExp(`^(?:${m})`, "u"));
const PLACE = String.raw`\p{Lu}[\p{L}.\- ]{1,40}`;
const DATE = String.raw`(\d{1,2})\. {0,2}(\d{1,2}\.|\p{L}{3,9}) {0,2}((?:19|20)\d{2})(?!\d)`;
const SIGNED = new RegExp(String.raw`(?<![\p{L}\d])V[eo]? ${PLACE}?,? ?(?:dňa|dna|dne):? {0,2}${DATE}`, "gu");
const LINE = new RegExp(String.raw`^(?:V[eo]? ${PLACE},?|${PLACE},) ${DATE}\.?$`, "u");

const isoDay = (year: string, month: number, date: string) => {
  const day = `${year}-${String(month).padStart(2, "0")}-${date.padStart(2, "0")}`;
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : undefined;
};
const matched = (match: RegExpMatchArray) => {
  const [, date, month, year] = match;
  if (!date || !month || !year) return undefined;
  const name = month.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return isoDay(year, Number.parseInt(month, 10) || MONTHS.findIndex((pattern) => pattern.test(name)) + 1, date);
};

export function writtenDay(text: string): string | undefined {
  const clean = text.replace(/[\u00a0\t]/gu, " ");
  const found = [...clean.matchAll(SIGNED)].map(matched);
  for (const line of clean.split("\n")) if (line.length <= 90) { const hit = LINE.exec(line.trim()); if (hit) found.push(matched(hit)); }
  const days = new Set(found.filter((day) => day !== undefined));
  return days.size === 1 ? [...days][0] : undefined;
}

/** Deň z hlavičky `Date` e-mailu tak, ako ho uviedol odosielateľ, bez prepočtu časového pásma. */
export function mailDay(message: string): string | undefined {
  const header = message.split(/\r?\n\r?\n/u, 1)[0] ?? "";
  const match = /^Date:\s*(?:[a-z]{3},\s*)?(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})\b/imu.exec(header);
  const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match?.[2]?.toLowerCase() ?? "") + 1;
  return match?.[1] && match[3] && month ? isoDay(match[3], month, match[1]) : undefined;
}
