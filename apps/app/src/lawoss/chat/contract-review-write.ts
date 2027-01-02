// Návrh č. 100: vybrané zmeny z karty zapíše do kópie appka sama, cez ten istý editor Wordu, aký má advokát otvorený.
// Asistent sa na zápise nezúčastňuje, preto je v kópii presne to, čo bolo na karte.
import { contractPassage, contractWritable, redlinedPath, smallestChange, WordEditAppliedSchema, WordEditOutcomeSchema, WordInsertedSchema, WordParagraphsSchema, type ContractFinding, type ContractReview } from "@legalwork/types/lawoss-contract-review";

export type DocumentEditor = {
  open: (args: { sessionId: string; path: string; copyTo?: string; show?: boolean }) => Promise<unknown>;
  execute: (actionId: string, args: { sessionId: string; path: string; toolName: string; args: Record<string, unknown> }) => Promise<unknown>;
};

const MAX_COPIES = 50;
const fileName = (path: string): string => path.split("/").at(-1) ?? path;
/** Súbor z pripojeného priečinka má celú cestu; kópia patrí do priečinka klienta. */
const inProject = (path: string): string => /^(?:\/|[A-Za-z]:\/)/.test(path.replaceAll("\\", "/")) ? fileName(path.replaceAll("\\", "/")) : path;

/** Prvý voľný názov kópie. Jestvujúci súbor sa nikdy neprepíše. */
export async function freeCopyPath(path: string, exists: (path: string) => Promise<boolean>): Promise<string> {
  for (let attempt = 1; attempt <= MAX_COPIES; attempt++) {
    const candidate = redlinedPath(inProject(path), attempt);
    if (!await exists(candidate)) return candidate;
  }
  throw new Error("Too many copies of this contract.");
}

/** Odsek s týmto textom v živom dokumente; `null`, keď tam nie je, alebo ich je viac. */
async function paragraphWith(editor: DocumentEditor, target: { sessionId: string; path: string }, quote: string) {
  // Všetky odseky naraz: medzery a pomlčky v súbore sa môžu líšiť od prečítaného textu, preto porovnáva `contractPassage`.
  const found = WordParagraphsSchema.parse(await editor.execute("document.agent_tool", { ...target, toolName: "find_text", args: { query: " ", limit: 100_000 } })).data;
  const places = found.matches.flatMap((match) => {
    const range = contractPassage(match.text, quote);
    return range && range !== "ellipsis" ? [{ ...match, before: match.text.slice(range.start, range.end) }] : [];
  });
  return places.length === 1 ? { documentId: found.documentId, draftRevision: found.draftRevision, ...places[0] } : null;
}

/** `undated`: zmena je zapísaná, ale komentár s dátumom znenia zákona sa k nej pridať nepodarilo. */
export type WrittenCopy = { path: string; written: number[]; skipped: number[]; undated: number[] };

export async function writeContractCopy(editor: DocumentEditor, sessionId: string, review: Pick<ContractReview, "path" | "format">, findings: readonly ContractFinding[], copyTo: string, lawNote: (finding: ContractFinding) => string | null): Promise<WrittenCopy> {
  await editor.open({ sessionId, path: review.path, copyTo, show: true });
  const target = { sessionId, path: copyTo };
  const written: number[] = [], skipped: number[] = [], undated: number[] = [];
  /** `null`: nástroj nič nezmenil. Zmena, ktorá je v editore, ale neuložila sa, je chyba, nie vynechaný bod. */
  const run = async (toolName: string, args: Record<string, unknown>) => {
    const outcome = WordEditOutcomeSchema.parse(await editor.execute("document.agent_tool", { ...target, toolName, args }));
    if (outcome.ok && outcome.saved !== false) return outcome;
    if (WordEditAppliedSchema.safeParse(outcome.data).success) throw new Error(outcome.error ?? "The change was not saved.");
    return null;
  };
  for (const finding of findings) {
    if (!contractWritable(review, finding) || !finding.quote || !finding.proposal) continue;
    const place = await paragraphWith(editor, target, finding.quote);
    if (!place || place.editable === false) { skipped.push(finding.n); continue; }
    const identity = { documentId: place.documentId, draftRevision: place.draftRevision };
    const change = smallestChange(place.text, place.before, finding.proposal);
    const inserted = finding.kind === "missing" ? finding.proposal.split(/\n\s*\n/).map((text) => ({ text: text.trim() })) : null;
    const done = inserted
      ? await run("edit", { ...identity, operations: [{ operation: "insert_paragraphs", placement: "after", paraId: place.paraId, area: place.location.area, paragraphs: inserted }] })
      : await run("suggest_change", { ...identity, paraId: place.paraId, area: place.location.area, search: change.before, replaceWith: change.after });
    if (!done) { skipped.push(finding.n); continue; }
    written.push(finding.n);
    const note = lawNote(finding);
    if (!note) continue;
    const paraId = inserted ? WordInsertedSchema.safeParse(done.data).data?.[0] : place.paraId;
    if (!paraId || !await run("add_comment", { paraId, text: note })) undated.push(finding.n);
  }
  return { path: copyTo, written, skipped, undated };
}

/** Otvorí Word vedľa chatu a posunie ho na odsek s citátom. */
export async function showInWord(editor: DocumentEditor, sessionId: string, path: string, quote: string | null): Promise<void> {
  await editor.open({ sessionId, path, show: true });
  const place = quote ? await paragraphWith(editor, { sessionId, path }, quote) : null;
  if (!place) return;
  // Karta s dokumentom sa práve presunula do okna; posun potrebuje hotové rozloženie.
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await editor.execute("document.agent_tool", { sessionId, path, toolName: "scroll", args: { paraId: place.paraId } });
}
