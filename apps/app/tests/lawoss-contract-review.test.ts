// Návrh č. 100: na kartu nesmie prejsť citát, ktorý v zmluve nie je, a do kópie ide presne to, čo karta ukázala.
import { describe, expect, test } from "bun:test";
import { changeParts, citedLaws, contractPassage, redlinedPath, reviewContract, smallestChange, type CitedLaw, type ContractFindingInput, type ContractReviewInput, type ContractText } from "@legalwork/types/lawoss-contract-review";
import { freeCopyPath, showInWord, writeContractCopy, type DocumentEditor } from "../src/lawoss/chat/contract-review-write";

const DUE = "4.2 Faktúra je splatná do 90 dní odo dňa jej doručenia objednávateľovi.";
const PENALTY = "9.1 Pri omeškaní zaplatí zhotoviteľ zmluvnú pokutu 0,5 % z ceny diela za každý deň omeškania.";
const END = "11.3 Zmluva nadobúda účinnosť dňom podpisu.";
const contract: ContractText = { path: "zmluvy/dielo.docx", hash: "h", format: "docx", complete: true, sections: [{ part: "body", page: null, text: [DUE, PENALTY, END].join("\n\n"), complete: true }] };
const LAW = "Zmluvné strany si môžu dohodnúť lehotu splatnosti najviac 60 dní.";
const source = "lawoss-zdroj://sk/predpis/513/1991/340a";
const DAY = "2026-12-31";

const input = (...findings: ContractFindingInput[]): ContractReviewInput => ({ path: contract.path, client: "zhotoviteľ", law: "sk", findings });
const due: ContractFindingInput = { kind: "conflict", title: "Splatnosť 90 dní", clause: "čl. 4.2", quote: DUE, reason: "Pridlhá lehota.", law: [{ source, quote: "lehotu splatnosti najviac 60 dní" }], proposal: DUE.replace("90", "30") };
const laws = (data: ContractReviewInput, status: "found" | "unavailable" | "not_found" = "found") => new Map([...citedLaws(data, DAY)].map(([key, target]): [string, CitedLaw] => [key, {
  target, result: status === "found" ? { status, text: LAW, effectiveFrom: "2026-01-01", effectiveTo: null, checkedAt: "2026-12-31T10:00:00.000Z", sourceUrl: "https://static.slov-lex.sk/" } as CitedLaw["result"] : status === "not_found" ? { status } as CitedLaw["result"] : null,
}]));
const run = (data: ContractReviewInput, text = contract, status?: "found" | "unavailable" | "not_found") => reviewContract(data, text, laws(data, status), DAY);
const card = (data: ContractReviewInput, text = contract, status?: "found" | "unavailable" | "not_found") => {
  const result = run(data, text, status);
  if (!result.ok) throw new Error(JSON.stringify(result.rejected));
  return result.review;
};

describe("overenie nálezov", () => {
  test("vymyslený, skrátený ani príliš krátky citát sa na kartu nedostane", () => {
    const result = run(input({ ...due, quote: "Faktúra je splatná do 120 dní odo dňa jej doručenia." }, { ...due, quote: "Faktúra je splatná … objednávateľovi." }, { ...due, quote: "90 dní" }, { ...due, quote: undefined }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejected.map((item) => [item.index, item.field])).toEqual([[1, "quote"], [2, "quote"], [3, "quote"], [4, "quote"]]);
  });

  test("karta nesie text zo súboru, nie odpis asistenta", () => {
    const review = card(input({ ...due, quote: DUE.toUpperCase().replaceAll(" ", "  ") }));
    expect(review.findings[0].quote).toBe(DUE);
  });

  test("rozpor bez overeného ustanovenia sa ukáže ako riziko a zákon ako neoverený", () => {
    expect(card(input(due)).findings[0]).toMatchObject({ kind: "conflict", lawUnverified: false });
    expect(card(input(due), contract, "unavailable").findings[0]).toMatchObject({ kind: "risk", lawUnverified: true });
    expect(card(input({ ...due, law: undefined })).findings[0]).toMatchObject({ kind: "risk", lawUnverified: true });
  });

  test("karta nesie znenie a čas kontroly len pri overenom ustanovení", () => {
    expect(card(input(due)).findings[0].law[0]).toMatchObject({ verified: true, effectiveFrom: "2026-01-01", checkedAt: "2026-12-31T10:00:00.000Z" });
    expect(card(input(due), contract, "unavailable").findings[0].law[0]).toMatchObject({ verified: false, effectiveFrom: null, checkedAt: null });
  });

  test("znenie, ktoré v ustanovení nie je, sa vráti aj s úradným textom", () => {
    const result = run(input({ ...due, law: [{ source, quote: "lehota splatnosti je najviac 45 dní" }] }));
    expect(result).toMatchObject({ ok: false, rejected: [{ index: 1, field: "law", officialText: LAW }] });
    expect(run(input(due), contract, "not_found")).toMatchObject({ ok: false, rejected: [{ field: "law" }] });
  });

  test("nálezy idú od najvážnejšieho a chýbajúci bod nepotrebuje citát", () => {
    const review = card(input({ kind: "missing", title: "Práce navyše", reason: "Neupravené." }, { ...due, kind: "risk", law: undefined }, due));
    expect(review.findings.map((item) => [item.n, item.kind])).toEqual([[1, "conflict"], [2, "risk"], [3, "missing"]]);
    expect(review.findings[2].quote).toBeNull();
  });

  test("návrh bez zmeny a návrh k textu, ktorý je v zmluve dvakrát, sa vrátia", () => {
    expect(run(input({ ...due, proposal: DUE }))).toMatchObject({ ok: false, rejected: [{ field: "proposal" }] });
    const twice = { ...contract, sections: [{ ...contract.sections[0], text: `${DUE}\n\n${DUE}` }] };
    expect(run(input(due), twice)).toMatchObject({ ok: false, rejected: [{ field: "proposal" }] });
  });

  test("návrh so značkami Markdownu alebo HTML sa vráti, miesta na doplnenie ostanú", () => {
    // Alfa 55: model vetu na vypustenie prečiarkol a appka ju zapísala do Wordu aj so znakmi ~~.
    for (const proposal of [`${DUE.replace("90", "30")} ~~Lehota je obvyklá.~~`, DUE.replace("90", "**30**"), DUE.replace("90", "<del>90</del> 30"), `${DUE.replace("90", "30")}</s>`])
      expect(run(input({ ...due, proposal }))).toMatchObject({ ok: false, rejected: [{ index: 1, field: "proposal" }] });
    expect(run(input({ kind: "missing", title: "Práce navyše", reason: "Neupravené.", proposal: "**Práce navyše** len písomne." }))).toMatchObject({ ok: false, rejected: [{ field: "proposal" }] });
    expect(card(input({ ...due, proposal: DUE.replace("90", "______") })).findings[0].proposal).toContain("______");
    expect(card(input({ ...due, proposal: DUE.replace("90 dní", "30 dní (< 60 dní, 5 * 6)") })).findings).toHaveLength(1);
  });

  test("v PDF sa nájde aj bod cez dve strany a nesie číslo strany", () => {
    const [first, second] = [DUE.slice(0, 34), DUE.slice(34)];
    const pdf: ContractText = { ...contract, format: "pdf", complete: false, sections: [{ part: "body", page: 3, text: first, complete: true }, { part: "body", page: 4, text: second, complete: false }] };
    const review = card(input(due), pdf);
    expect(review.findings[0].page).toBe(3);
    expect(review.read).toMatchObject({ complete: false, pages: 2, unreadPages: [4] });
  });
});

describe("znenie, ktoré sa zapíše", () => {
  test("bodka a číslo bodu nezostanú v zmluve dvakrát", () => {
    const [finding] = card(input({ ...due, quote: DUE.slice(0, -1) })).findings;
    expect(finding.quote).toBe(DUE);
    const [open] = card(input({ ...due, proposal: DUE.replace("90", "30").slice(0, -1) })).findings;
    expect(open.proposal).toBe(DUE.replace("90", "30"));
    expect(contractPassage("(1) Kupujúci platí vopred.", "(1)  kupujúci platí vopred.")).toEqual({ start: 0, end: 26 });
  });

  test("číslo, ktoré dopĺňa Word, sa do textu nevloží", () => {
    const auto = { ...contract, sections: [{ ...contract.sections[0], text: DUE.slice(4) }] };
    const [finding] = card(input(due), auto).findings;
    expect([finding.quote, finding.proposal]).toEqual([DUE.slice(4), DUE.slice(4).replace("90", "30")]);
  });

  test("citát s iným číslom na začiatku v zmluve nie je", () => {
    const text = "4. Faktúra je splatná do 60 dní od doručenia faktúry.";
    expect(contractPassage(text, "30 dní od doručenia faktúry")).toBeNull();
    expect(contractPassage(text, "60 dní od doručenia faktúry")).not.toBeNull();
    expect(contractPassage(text, "5. Faktúra je splatná do 60 dní")).toBeNull();
    expect(contractPassage("Účinnosť od 14. januára nasledujúceho roka.", "15. januára nasledujúceho roka")).toBeNull();
    // Číslo bodu dopĺňa Word, v texte nie je.
    for (const mark of ["4.2", "4.", "4", "a)"]) expect(contractPassage("Úvod 2026\nFaktúra je splatná do 60 dní.", `${mark} Faktúra je splatná do 60 dní.`)).not.toBeNull();
  });

  // Audit L094-01: odrezané „30“ menilo sumu, ktorá by sa zapísala do zmluvy.
  test("suma ani dátum na začiatku návrhu nie sú číslo bodu", () => {
    const sentence = "Zmluvná pokuta je 0,5 % z ceny diela za každý deň omeškania.";
    const auto = { ...contract, sections: [{ ...contract.sections[0], text: sentence }] };
    const proposed = (proposal: string, clause = "čl. 9.1", quote = sentence) => card(input({ ...due, clause, quote, proposal }), auto).findings[0].proposal;
    for (const text of ["30 EUR zaplatí zhotoviteľ za každý deň omeškania.", "15. januára 2027 zaplatí zhotoviteľ pokutu.", "2.5 EUR zaplatí zhotoviteľ za každý deň omeškania."]) {
      expect(proposed(text)).toBe(text);
      expect(proposed(text, "čl. 9.1", `9.1 ${sentence}`)).toBe(text);
    }
    expect(proposed("9.1 Pokuta je 10 EUR.")).toBe("Pokuta je 10 EUR.");
    expect(proposed("9. Pokuta je 10 EUR.", "čl. 9")).toBe("Pokuta je 10 EUR.");
    expect(proposed("a) pokuta je 10 EUR.")).toBe("pokuta je 10 EUR.");
  });

  test("mení sa len to, čo sa líši, a hľadaný text je v odseku raz", () => {
    expect(changeParts(DUE, DUE.replace("90", "30"))).toMatchObject({ head: "4.2 Faktúra je splatná do ", before: "90", after: "30", tail: " dní odo dňa jej doručenia objednávateľovi." });
    expect(smallestChange(DUE, DUE, DUE.replace("90", "30"))).toEqual({ before: "90", after: "30" });
    const paragraph = "Do 5 dní oznámi, do 5 dní vráti.";
    const change = smallestChange(paragraph, paragraph, "Do 5 dní oznámi, do 9 dní vráti.");
    expect(paragraph.split(change.before)).toHaveLength(2);
    expect(paragraph.replace(change.before, change.after)).toBe("Do 5 dní oznámi, do 9 dní vráti.");
    const added = smallestChange(paragraph, paragraph, "Do 5 dní písomne oznámi, do 5 dní vráti.");
    expect(paragraph.replace(added.before, added.after)).toBe("Do 5 dní písomne oznámi, do 5 dní vráti.");
  });

  test("pre bodku sa neškrtá celé slovo a číslo s čiarkou ostane vcelku", () => {
    expect(changeParts("Cena je pevná.", "Cena je pevná pre tento rozsah.")).toEqual({ head: "Cena je pevná", before: "", after: " pre tento rozsah", tail: "." });
    expect(changeParts("Pokuta 0,5 % denne.", "Pokuta 0,05 % denne.")).toMatchObject({ before: "0,5", after: "0,05" });
  });

  test("pevná medzera v súbore ostane, aj keď ju návrh nemá", () => {
    const hard = DUE.replace("90 dní", "90\u00a0dní");
    const change = smallestChange(hard, hard, DUE.replace("doručenia", "prevzatia"));
    expect(change).toEqual({ before: "doručenia", after: "prevzatia" });
  });
});

/** Editor nad obyčajnými odsekmi: `suggest_change` nahradí jediný výskyt, `edit` vloží odsek, každá zmena zvýši revíziu.
 * Navrhnutý odsek `find_text` rovnako ako skutočný editor nevidí, jeho značku vráti len `edit`. */
function fakeEditor(paragraphs: string[], options: { locked?: number; unsaved?: boolean; noComments?: boolean } = {}) {
  const state = paragraphs.map((text, index) => ({ paraId: `p${index}`, text }));
  const calls: string[] = [];
  const comments: [string, string][] = [];
  let revision = 1;
  const editor: DocumentEditor = {
    open: async (args) => { calls.push(`open ${args.path}${args.copyTo ? ` -> ${args.copyTo}` : ""}`); return { ok: true }; },
    execute: async (_action, { path, toolName, args }) => {
      calls.push(`${toolName} ${path}`);
      const identity = { documentId: "doc", draftRevision: revision };
      if (toolName === "find_text") return { ok: true, saved: false, data: { ...identity, matches: state.map((item, index) => ({ ...item, text: item.paraId.startsWith("n") ? "" : item.text, index, editable: index !== options.locked, location: { area: "main", story: "body" } })) } };
      if (toolName === "scroll") return { ok: true, data: String(args.paraId) };
      if (toolName === "add_comment") {
        if (options.noComments) return { ok: false, error: "blocked" };
        comments.push([state.find((item) => item.paraId === args.paraId)?.text ?? "?", String(args.text)]);
        revision++;
        return { ok: true, saved: true, data: { ...identity, draftRevision: revision } };
      }
      if (args.draftRevision !== revision) return { ok: false, error: "stale" };
      revision++;
      if (options.unsaved) return { ok: false, saved: false, error: "not saved", data: { applied: true } };
      if (toolName === "suggest_change") {
        const item = state.find((candidate) => candidate.paraId === args.paraId);
        if (!item || item.text.split(String(args.search)).length !== 2) return { ok: false, error: "ambiguous" };
        item.text = item.text.replace(String(args.search), () => String(args.replaceWith));
      } else {
        const [operation] = args.operations as { paraId: string; paragraphs: { text: string }[] }[];
        const inserted = operation.paragraphs.map((item, index) => ({ paraId: `n${revision}-${index}`, text: item.text }));
        state.splice(state.findIndex((candidate) => candidate.paraId === operation.paraId) + 1, 0, ...inserted);
        return { ok: true, saved: true, data: { ...identity, draftRevision: revision, operations: [{ index: 0, operation: "insert_paragraphs", success: true, data: { result: { applied: true, paragraphIds: inserted.map((item) => item.paraId) } } }], appliedOperations: [0] } };
      }
      return { ok: true, saved: true, data: { ...identity, draftRevision: revision } };
    },
  };
  return { editor, calls, comments, texts: () => state.map((item) => item.text) };
}

const noNote = () => null;

describe("zápis do kópie", () => {
  const review = card(input(due, { kind: "risk", title: "Pokuta", quote: PENALTY, reason: "Bez stropu.", proposal: PENALTY.replace("omeškania.", "omeškania, najviac 10 % z ceny diela.") }, { kind: "missing", title: "Práce navyše", quote: END, reason: "Neupravené.", proposal: "11.4 Práce navyše sa vykonajú len na základe písomného dodatku." }));

  test("kópia obsahuje presne znenie z karty a originál sa nikdy neupravuje", async () => {
    const word = fakeEditor([DUE, PENALTY, END]);
    const result = await writeContractCopy(word.editor, "chat", review, review.findings, "zmluvy/dielo.redlined.docx", noNote);
    expect(result).toEqual({ path: "zmluvy/dielo.redlined.docx", written: [1, 2, 3], skipped: [], undated: [] });
    expect(word.comments).toEqual([]);
    expect(word.texts()).toEqual([review.findings[0].proposal, review.findings[1].proposal, END, review.findings[2].proposal].map(String));
    expect(word.calls[0]).toBe("open zmluvy/dielo.docx -> zmluvy/dielo.redlined.docx");
    expect(word.calls.slice(1).every((call) => call.endsWith(" zmluvy/dielo.redlined.docx"))).toBe(true);
  });

  test("bod, ktorý sa medzitým zmenil alebo je zamknutý, sa preskočí a ostatné sa zapíšu", async () => {
    const changed = fakeEditor([DUE.replace("90", "60"), PENALTY, END]);
    expect(await writeContractCopy(changed.editor, "chat", review, review.findings, "k.docx", noNote)).toMatchObject({ written: [2, 3], skipped: [1] });
    expect(changed.texts()[0]).toBe(DUE.replace("90", "60"));
    const locked = fakeEditor([DUE, PENALTY, END], { locked: 1 });
    expect(await writeContractCopy(locked.editor, "chat", review, review.findings, "k.docx", noNote)).toMatchObject({ written: [1, 3], skipped: [2] });
  });

  test("komentár so znením zákona ide k zmenenému aj k novému odseku", async () => {
    const note = (finding: { n: number }) => finding.n === 2 ? null : `zákon ${finding.n}`;
    const word = fakeEditor([DUE, PENALTY, END]);
    expect(await writeContractCopy(word.editor, "chat", review, review.findings, "k.docx", note)).toMatchObject({ written: [1, 2, 3], undated: [] });
    expect(word.comments).toEqual([[String(review.findings[0].proposal), "zákon 1"], [String(review.findings[2].proposal), "zákon 3"]]);
    const blocked = fakeEditor([DUE, PENALTY, END], { noComments: true });
    expect(await writeContractCopy(blocked.editor, "chat", review, review.findings, "k.docx", note)).toMatchObject({ written: [1, 2, 3], skipped: [], undated: [1, 3] });
  });

  test("zmena, ktorá sa neuložila, je chyba, nie preskočený bod", async () => {
    const word = fakeEditor([DUE, PENALTY, END], { unsaved: true });
    await expect(writeContractCopy(word.editor, "chat", review, review.findings, "k.docx", noNote)).rejects.toThrow("not saved");
  });

  test("jestvujúca kópia sa neprepíše a súbor z pripojeného priečinka dostane kópiu u klienta", async () => {
    const taken = new Set(["zmluvy/dielo.redlined.docx", "zmluvy/dielo.redlined-2.docx"]);
    expect(await freeCopyPath("zmluvy/dielo.docx", async (path) => taken.has(path))).toBe("zmluvy/dielo.redlined-3.docx");
    expect(await freeCopyPath("/Users/x/Prijaté/dielo.docx", async () => false)).toBe("dielo.redlined.docx");
    expect(redlinedPath("dielo.redlined.docx", 2)).toBe("dielo.redlined-2.docx");
  });

  test("klik na bod otvorí originál a posunie ho na odsek", async () => {
    globalThis.requestAnimationFrame ??= (run) => { queueMicrotask(() => run(0)); return 0; };
    const word = fakeEditor([DUE, PENALTY, END]);
    await showInWord(word.editor, "chat", "zmluvy/dielo.docx", PENALTY);
    expect(word.calls).toEqual(["open zmluvy/dielo.docx", "find_text zmluvy/dielo.docx", "scroll zmluvy/dielo.docx"]);
  });
});
