/**
 * okf-memory — CLI nad pamäťovým jadrom.
 *
 * Zápis je zámerne opt-in: bez `--apply` je každý príkaz iba náhľad.
 * Hranica nie je v prompte, ale v nástroji — agent, ktorý zabudne `--apply`,
 * nič neprepíše.
 */

import { readManualStatus } from "./manual-status.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  readStore, readScope, fileFor, type ScopeOptions, syncProjections, writeIndex, writeLog, hasMatterCard, ProjectionWriteError, retrofitStatusFile, ensureBrain, applyRecordWrite,
  findOfficeDir, OFFICE_DIR,
  jurisdictionFromCard, jurisdictionFromClientCard, documentLanguageFromCard, MEMORY_DIR, statusLinkResolver, findClientDir, STATUS_FILE,
} from "./store.ts";
import { parseRecord, serializeRecord, recordRevision, type OkfRecord } from "./record.ts";
import { planWrite, assertHasSource, type Approval, type WriteDiff } from "./write.ts";
import { maskRecord } from "./mask.ts";
import { composePreamble } from "./preamble.ts";
import { fieldLabel, typeLabel, SCREENING_PROVISION, type Jurisdiction } from "./schema.ts";
import { renderStatus, RenderConflictError, statusSkeleton } from "./render.ts";
import type { DocumentLanguage } from "./document-language.ts";
import { validateStore } from "./validate.ts";
import { inspectStandingAuthorization, readNameLeakSeverity, CONFIG_FILE } from "./config.ts";

import { readWorkspaceMemory, renderWorkspaceMemory, saveWorkspaceMemory, type WorkspaceMemorySaveRequest } from "./workspace-memory.ts";
import { decodeText } from "./text-decode.ts";
import { readTextFile } from "./safe-read.ts";

const dnes = (): string => new Date().toISOString().slice(0, 10);

export interface CliResult {
  readonly code: number;
  readonly out: string;
}

const USAGE = [
  "okf-memory — pamäť spisu (OKF)",
  "",
  "  okf-memory read     <spis>            prehľad pamäte (profil má prednosť)",
  "  okf-memory workspace-read <spis> [--json] [--matter id] [--allow-root /absolute]…",
  "  okf-memory workspace-save <spis> --file request.json [--apply] [--json] [--matter id] [--allow-root /absolute]…",
  "  okf-memory preamble <spis>            pravidlá, poučenia a ban-list na začiatok session",
  "  okf-memory validate <spis>            kontrola schémy, únikov L2→L3 a odkazov",
  "  okf-memory sync     <spis> [--apply]  projekcia do _STATUS.md, index.md a log.md",
  "  okf-memory retrofit <spis> [--apply]  doplní markery do existujúcich sekcií _STATUS.md",
  "  okf-memory aml      <spis>            subjekty a stav AML preverenia",
  "  okf-memory write    <spis> --file <záznam.md> --reason \"…\" [--apply]",
  "",
  "  Pri úprave existujúceho záznamu: --if-revision <SHA256 z read>",
  "  Zápis do L1 a L3 CLI len navrhne: schválenie advokáta sa nedá odovzdať",
  "  argumentom ani súborom, viď AGENTNI-ZAPISY.md.",
  "  okf-memory init     <spis> [--sk|--cz] [--apply]   BRAIN.md a adresár pamäte",
  "",
  "Bez --apply sa nič nezapisuje.",
].join("\n");

/** Hodnota prepínača s hodnotou: `--file cesta`. Chýbajúca hodnota nie je hodnota. */
function flagValue(rest: readonly string[], name: string): string | undefined {
  const i = rest.indexOf(name);
  if (i === -1) return undefined;
  const v = rest[i + 1];
  return v === undefined || v.startsWith("--") ? undefined : v;
}

/** Token for the unmasked canonical persisted record; no secret or user identity. */
function revisionHash(record: OkfRecord): string {
  return createHash("sha256").update(recordRevision(record) ?? "").digest("hex");
}

function ok(out: string): CliResult {
  return { code: 0, out };
}

/** Slovenské a české skloňovanie po číslovke: 1 riadok, 2–4 riadky, 5+ riadkov. */
function problemLines(problems: readonly { file: string; message: string }[]): string[] {
  if (problems.length === 0) return [];
  return [
    "NEÚPLNÉ ČÍTANIE — nečitateľné súbory:",
    ...problems.map((p) => `  ERROR PARSE_ERROR ${p.file}: ${p.message}`),
    "",
  ];
}

function riadkov(n: number): string {
  if (n === 1) return "1 riadok";
  if (n >= 2 && n <= 4) return `${n} riadky`;
  return `${n} riadkov`;
}

/** Slovenčina skloňuje: „Nový záznam", ale „Zmena záznamu". */
function nadpisZapisu(kind: WriteDiff["kind"]): string {
  if (kind === "create") return "Nový záznam";
  if (kind === "delete") return "Zmazanie záznamu";
  return "Zmena záznamu";
}

/** 1 záznam, 2–4 záznamy, 5+ záznamov. */
function zaznamov(n: number): string {
  if (n === 1) return "1 záznam";
  if (n >= 2 && n <= 4) return `${n} záznamy`;
  return `${n} záznamov`;
}

/** Detect the opt-in entry before running its stricter reader, preserving canonical paths. */
function workspaceProfilePresent(directory: string): boolean {
  try {
    const control = join(directory, ".lawoss");
    let stat;
    try { stat = lstatSync(control); }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return false; throw error; }
    if (!stat.isDirectory()) return true;
    try { lstatSync(join(control, "memory-profile.json")); return true; }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return false; throw error; }
  } catch { return true; }
}

/** Strict opt-in arguments: a missing/duplicate value must never broaden authority. */
function workspaceArguments(rest: readonly string[], save: boolean) {
  const allowedRoots: string[] = [];
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    if (flag === "--json" || (save && flag === "--apply")) {
      if (switches.has(flag)) throw new Error(`Duplicate flag: ${flag}`);
      switches.add(flag); continue;
    }
    if (flag !== "--allow-root" && flag !== "--matter" && !(save && flag === "--file")) throw new Error(`Unknown argument: ${flag}`);
    const value = rest[++i];
    if (!value || value.startsWith("--")) throw new Error(`Missing value: ${flag}`);
    if (flag === "--allow-root") {
      if (!isAbsolute(value) || value.includes("\0")) throw new Error("--allow-root requires an absolute directory path");
      allowedRoots.push(value);
    } else {
      if (values.has(flag)) throw new Error(`Duplicate flag: ${flag}`);
      values.set(flag, value);
    }
  }
  if (save && !values.has("--file")) throw new Error("workspace-save requires --file request.json");
  const matterId = values.get("--matter");
  return { options: { allowedRoots, ...(matterId !== undefined ? { matterId } : {}) },
    json: switches.has("--json"), apply: switches.has("--apply"), file: values.get("--file") };
}

/** Plánovaný zápis: diff, priečinok, kam záznam ide (spis alebo kancelária), a súbor záznamu v ňom. */
export interface RecordWritePlan {
  readonly diff: WriteDiff;
  readonly targetDir: string;
  readonly file: string;
  /**
   * Projekcie, ktoré zápis s `refresh` obnoví (koord. #121): absolútne cesty
   * k index.md, log.md a _STATUS.md. Karta hostiteľa ich ukáže advokátovi.
   */
  readonly projections: readonly string[];
}

export interface RecordWriteResult extends CliResult {
  /** Prítomný, keď návrh prešiel bránami (náhľad aj zápis); pri odmietnutí chýba. */
  readonly plan?: RecordWritePlan;
}

/**
 * `okf-memory write` nad textom návrhu namiesto súboru: ten istý kód pre CLI aj hostiteľa
 * (LAWOSS `lawoss_memory_write`), ktorý návrh nepíše do priečinka klienta. Bez `apply` iba náhľad.
 *
 * `approval` odovzdáva len hostiteľ v procese, keď schválenie získal od človeka mimo dosahu
 * agenta (koord. #115). Z argumentov CLI ani zo súboru, ktorý vie zapísať agent, nikdy nepochádza.
 */
export function writeRecord(
  dir: string,
  text: string,
  { reason, approval, expectedRevision, apply, refresh = false }: {
    reason: string; approval?: Approval | undefined; expectedRevision?: string | undefined; apply: boolean;
    /**
     * Po zápise obnoviť index.md, log.md a _STATUS.md (koord. #121). CLI áno;
     * hostiteľ nie — jeho karta schvaľuje zmenu presne jedného súboru.
     */
    refresh?: boolean;
  },
): RecordWriteResult {
  let after: OkfRecord;
  try {
    after = parseRecord(text);
  } catch (e) {
    return { code: 2, out: `Návrh sa nedá prečítať: ${e instanceof Error ? e.message : String(e)}` };
  }

  // L1 a L3 patria kancelárii. `write <spis>` ich doteraz nechal v spise —
  // z jedného testu skončilo jedenásť prameňov vo veciach a kancelária
  // zostala prázdna. Ak kancelária existuje, smerujú tam. Brána úniku sa
  // ale posudzuje voči spisu, z ktorého zápis prichádza (viď applyRecordWrite).
  const office = findOfficeDir(dir);
  const cielovy =
    after.layer !== "L2" && office && resolve(office) !== resolve(dir) ? office : dir;
  const store = readStore(cielovy);
  const before = store.records.find((r) => r.id === after.id);

  // Identifikátory sa razia v spise, kancelária je spoločná. Keď do nej
  // druhá vec pošle svoje vlastné A-001, vyzerá to ako prepis prvého —
  // append-only brána ho odmietne, ale s vysvetlením o histórii, ktoré
  // nikomu nič nepovie. `created` je nemenné, takže iný dátum založenia
  // pod tým istým id je iný záznam, nie úprava.
  if (before && before.created !== after.created) {
    const prefix = after.id.replace(/\d+$/, "");
    const max = store.records
      .filter((r) => r.id.startsWith(prefix))
      .reduce((m, r) => Math.max(m, Number(r.id.slice(prefix.length)) || 0), 0);
    const volne = `${prefix}${String(max + 1).padStart(3, "0")}`;
    return {
      code: 1,
      out:
        `ODMIETNUTÉ: identifikátor ${after.id} už v ${cielovy === dir ? "spise" : OFFICE_DIR + "/"} ` +
        `patrí inému záznamu („${before.title}", založený ${before.created}). ` +
        `Voľné je ${volne} — prečísluj návrh aj odkazy naň.`,
    };
  }

  if (before && expectedRevision === undefined) {
    return { code: 1, out: `ODMIETNUTÉ: úprava ${after.id} vyžaduje --if-revision <SHA256 z read>. Načítaj záznam a priprav návrh z jeho aktuálneho stavu.` };
  }
  if (expectedRevision !== undefined && (!before || revisionHash(before) !== expectedRevision)) {
    return { code: 1, out: `ODMIETNUTÉ: revízia ${after.id} sa nezhoduje alebo záznam už neexistuje. Načítaj ho znova, zosúlaď zmeny a priprav nový návrh; neopakuj starý zápis.` };
  }

  let diff: WriteDiff;
  try {
    assertHasSource(after);
    diff = planWrite(before, after, reason);
  } catch (e) {
    return { code: 1, out: `ODMIETNUTÉ: ${e instanceof Error ? e.message : String(e)}` };
  }

  // Súbor záznamu tak, ako ho určí zápis (existujúci názov, inak `<id>-<titulok>.md`).
  let plan: RecordWritePlan;
  try {
    plan = { diff, targetDir: cielovy, file: fileFor(store, after), projections: refresh ? projectionTargets(dir, cielovy === dir) : [] };
  } catch (e) {
    return { code: 1, out: `ODMIETNUTÉ: ${e instanceof Error ? e.message : String(e)}` };
  }

  const out: string[] = [
    `${nadpisZapisu(diff.kind)} ${diff.id} (${after.type}, ${diff.layer})`,
    `Dôvod: ${diff.reason}`,
    "",
    ...diff.lines,
    "",
  ];
  if (cielovy !== dir) out.push(`Cieľ: ${OFFICE_DIR}/ — vrstva ${diff.layer} patrí kancelárii, nie spisu.`, "");
  // Bez kancelárie ostáva L1/L3 v spise ako pred smerovaním — ale nahlas.
  // Potichu to skončilo prameňom v spise a prázdnou kanceláriou.
  if (after.layer !== "L2" && !office)
    out.push(`Upozornenie: nad spisom sa nenašla kancelária (${OFFICE_DIR}/) — vrstva ${after.layer} ostáva v spise.`, "");

  if (!apply) {
    out.push(
      !diff.requiresApproval || approval !== undefined
        ? "dry-run: nič sa nezapísalo. Zapíš s --apply."
        : `dry-run: zápis do vrstvy ${diff.layer} vyžaduje schválenie advokáta. ` +
          `Agent ho cez okf-memory nezapíše. Ukáž návrh advokátovi.`,
    );
    return { ...ok(out.join("\n")), plan };
  }

  if (diff.requiresApproval && approval === undefined) {
    out.push(
      `ODMIETNUTÉ: zápis do vrstvy ${diff.layer} vyžaduje schválenie advokáta a okf-memory ho nevykoná. ` +
        `Schválenie sa nedá odovzdať argumentom ani súborom ${OFFICE_DIR}/${CONFIG_FILE}. ` +
        `Ukáž návrh advokátovi, nezapisuj ho iným spôsobom a nepokúšaj sa o to znova.`,
    );
    return { code: 1, out: out.join("\n") };
  }

  // Audit riadok sa pridáva AŽ po tom, čo návrh prešiel bránami. Keby sa
  // pridal skôr, história by rástla pri každom zápise a brána atomicity
  // pravdy by bola splnená vždy — teda by neplatila.
  let zapis = diff;
  if (approval !== undefined) {
    const auditovany: OkfRecord = {
      ...after,
      // Audit riadok je zmena obsahu, takže musí posunúť updated —
      // inak by ho zastavila kontrola bumpu. Nikdy ale dozadu: keď návrh
      // nesie neskorší dátum, deň schválenia ho nesmie prepísať.
      updated: after.updated > approval.at.slice(0, 10) ? after.updated : approval.at.slice(0, 10),
      timeline: [
        ...after.timeline,
        { date: approval.at.slice(0, 10), text: `schválil ${approval.by} — ${diff.reason}` },
      ],
    };
    // Druhý prechod bránami — tá istá chyba musí skončiť rovnako ako prvá:
    // kódom 1 a vetou, nie výpisom interpretu.
    try {
      zapis = planWrite(before, auditovany, reason);
    } catch (e) {
      return { code: 1, out: `ODMIETNUTÉ: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  try {
    applyRecordWrite(cielovy, zapis, approval, dir);
  } catch (e) {
    return { code: 1, out: `ODMIETNUTÉ: ${e instanceof Error ? e.message : String(e)}` };
  }

  out.push(`Zapísané: ${diff.id}${cielovy !== dir ? ` do ${OFFICE_DIR}/` : ""}${approval ? ` (schválil ${approval.by})` : ""}.`);
  // Koord. #121: ďalší agent číta index.md a _STATUS.md, nie adresár záznamov.
  // Bez obnovy by v nich chýbal záznam práve uložený (alebo visel zmazaný).
  // Záznam už na disku je, preto kód 0 (hostiteľ by inak hlásil „nič sa nezapísalo");
  // zlyhanie projekcie sa ale nehlási ticho — agent a advokát dostanú vetu, čo urobiť.
  const projekcia = refresh ? refreshProjections(dir) : undefined;
  if (projekcia) {
    out.push(
      `UPOZORNENIE: záznam je zapísaný, ale projekcie (index.md, log.md, _STATUS.md) sa neobnovili celé — ${projekcia} ` +
        `Kým sa neobnovia, ďalší agent v nich záznam neuvidí. Oprav príčinu a spusti \`sync --apply\`.`,
    );
  }
  return { ...ok(out.join("\n")), plan };
}

/**
 * Súbory, ktoré `refreshProjections` môže zmeniť. `index.md` a `log.md` vznikajú
 * len tam, kde je adresár pamäte (alebo doň ide práve tento záznam).
 */
export function projectionTargets(dir: string, recordHere: boolean): string[] {
  const memory = (base: string, here: boolean): string[] =>
    here || existsSync(join(base, MEMORY_DIR)) ? [join(base, MEMORY_DIR, "index.md"), join(base, MEMORY_DIR, "log.md")] : [];
  if (hasMatterCard(dir) && existsSync(join(dir, STATUS_FILE))) {
    const client = findClientDir(dir);
    return [join(dir, STATUS_FILE), ...memory(dir, recordHere), ...(client && resolve(client) !== resolve(dir) ? memory(client, false) : [])];
  }
  return memory(dir, recordHere);
}

/**
 * Obnoví projekcie po zápise: v spise so _STATUS.md index, log a status
 * (ako `sync`), inde index a log. Vráti dôvod zlyhania, inak `undefined`.
 */
function refreshProjections(dir: string): string | undefined {
  const problems: string[] = [];
  const attempt = (step: () => void): void => {
    try {
      step();
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
    }
  };
  // _STATUS.md sa obnovuje, kde už je; zápis záznamu ho nezakladá (to robí `init` alebo `sync`).
  if (hasMatterCard(dir) && existsSync(join(dir, STATUS_FILE))) {
    attempt(() => syncProjections(dir));
    // Konflikt v _STATUS.md (nadpis bez markerov) zastaví sync skôr, než sa
    // dostane k indexu; index a log konflikt nemajú, preto sa obnovia aj tak.
    if (problems.length) {
      attempt(() => writeIndex(dir));
      attempt(() => writeLog(dir));
    }
  } else {
    attempt(() => writeIndex(dir));
    attempt(() => writeLog(dir));
  }
  return problems.length ? problems.join(" ") : undefined;
}

/** `options` (host only): see `ScopeOptions`; used by `read` and `preamble`. */
export function runCli(argv: readonly string[], options: ScopeOptions = {}): CliResult {
  const [cmd, dir, ...rest] = argv;
  const apply = rest.includes("--apply");


  if (!cmd || !dir) return { code: 2, out: USAGE };
  if (!existsSync(dir)) return { code: 2, out: `Cesta neexistuje: ${dir}\n\n${USAGE}` };

  if (["workspace-read", "workspace-save", "read"].includes(cmd)) {
    let args;
    try { args = workspaceArguments(rest, cmd === "workspace-save"); }
    catch (error) { return { code: 2, out: `Invalid arguments: ${error instanceof Error ? error.message : String(error)}` }; }
    if (cmd === "workspace-save") {
      let request: WorkspaceMemorySaveRequest;
      try {
        // The writer validates the entire runtime schema; never reconstruct or weaken it here.
        // Windows PowerShell 5.1 zapíše `>` v UTF-16LE, `Set-Content -Encoding UTF8` s BOM.
        request = JSON.parse(decodeText(readFileSync(args.file!)));
      } catch (error) { return { code: 2, out: `Invalid request file: ${error instanceof Error ? error.message : String(error)}` }; }
      const report = saveWorkspaceMemory(dir, request, { ...args.options, apply: args.apply });
      return { code: ["preview", "committed", "already-applied"].includes(report.status) ? 0 : 1,
        out: args.json ? JSON.stringify(report, null, 2) : [
          `Workspace SAVE: ${report.status}`, ...report.problems.map(p => `${p.code}: ${p.message}`),
          ...report.changes.map(c => `${c.sourceId}: ${c.beforeSha256} → ${c.afterSha256} (${c.path})`),
          ...(report.historyPath ? [`History: ${report.historyPath}`] : []),
          ...(report.status === "preview" ? ["Preview only; nothing written. Apply explicitly with --apply."] : []),
        ].join("\n") };
    }
    if (cmd === "workspace-read" || workspaceProfilePresent(dir)) {
      const report = readWorkspaceMemory(dir, args.options);
      return { code: report.complete ? 0 : 1, out: args.json ? JSON.stringify(report, null, 2) : renderWorkspaceMemory(report) };
    }
    if (rest.length) return { code: 2, out: "Workspace flags require .lawoss/memory-profile.json; use workspace-read to inspect an absent profile." };
  } else if (["write", "init", "sync", "retrofit", "validate", "preamble", "aml"].includes(cmd) && workspaceProfilePresent(dir)) {
    return { code: 1, out: `ODMIETNUTÉ: ${cmd} uses typed OKF memory, but .lawoss/memory-profile.json is present. Use workspace-read / workspace-save; repair an invalid profile before continuing.` };
  }

  switch (cmd) {
    case "read": {
      const scope = readScope(dir, options);
      const problems = [...scope.problems];
      const inputs: string[] = [];
      try {
        const status = readManualStatus(readTextFile(join(dir, STATUS_FILE)), scope.records);
        if (status.content) inputs.push(`## Ručný stav — ${join(dir, STATUS_FILE)}`, status.message, status.content);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          problems.push({ file: join(dir, STATUS_FILE), message: error instanceof Error ? error.message : String(error) });
        }
      }
      const contextFiles = [
        { path: join(dir, "VSTUPY.md"), title: "Evidencia vstupov" },
        { path: join(dir, "KOMUNIKACNE-KANALY.md"), title: "Komunikačné kanály veci" },
        ...(scope.clientDir ? [
          { path: join(scope.clientDir, "VSTUPY.md"), title: "Evidencia vstupov klienta" },
          { path: join(scope.clientDir, "KOMUNIKACNE-KANALY.md"), title: "Komunikačné kanály klienta" },
        ] : []),
      ];
      for (const { path, title } of contextFiles) {
        try {
          inputs.push(`## ${title} — ${path}`, readTextFile(path));
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            problems.push({ file: path, message: error instanceof Error ? error.message : String(error) });
          }
        }
      }
      const lines = [
        ...problemLines(problems),
        `Spis: ${dir}`,
        `Jurisdikcia: ${scope.matter.jurisdiction}   Záznamov: ${scope.records.length}` +
          (scope.clientDir ? `, u klienta ${scope.clientRecords.length}` : "") +
          (scope.officeDir ? `, v kancelárii ${scope.officeRecords.length}` : ""),
        "",
        composePreamble(scope.records.map(maskRecord)),
        "",
        ...scope.records.map((r) => `## ${r.id} — ${typeLabel(r.type, r.jurisdiction)}\n\nRevision ${r.id}: ${revisionHash(r)}\n\n${serializeRecord(maskRecord(r))}`),
        ...inputs,
      ];
      return { code: problems.length ? 1 : 0, out: lines.join("\n") };
    }

    case "preamble": {
      const scope = readScope(dir, options);
      // Rovnaká hláška ako `read` — rozbitý súbor sa nesmie stratiť potichu.
      // Ban-list je záväzný (SKILL.md); ak z neho vinou parse chyby vypadne
      // prameň bez jediného varovania, agent cituje niečo, čo bolo zakázané.
      const problems = problemLines(scope.problems);
      const body = composePreamble(scope.records);
      const lines = body ? [...problems, body] : problems;
      return { code: scope.problems.length ? 1 : 0, out: lines.join("\n") };
    }

    case "validate": {
      const scope = readScope(dir);
      const office = findOfficeDir(dir);
      const findings = validateStore(scope.records, { nameLeakSeverity: readNameLeakSeverity(office) });
      const problems = problemLines(scope.problems);
      // Koord. #115: trvalé poverenie sa nepoužíva, súbor s ním vie zapísať aj agent.
      // Kto ho v konfigu má, musí sa dozvedieť, že zápisy do L1/L3 nekryje. Nečitateľný
      // konfig sa hlási ďalej, lebo nesie aj vzor klienta a prah mien.
      const kontrola = inspectStandingAuthorization(office);
      const poverenie: string[] = [];
      const nepouziva = "Trvalé poverenie sa nepoužíva a zápisy do L1/L3 nekryje (koord. #115).";
      if (kontrola.problem) {
        poverenie.push(`WARNING STANDING_AUTH_INVALID ${OFFICE_DIR}/${CONFIG_FILE}: ${kontrola.problem}. ${nepouziva}`);
      } else if (kontrola.auth) {
        poverenie.push(
          `WARNING STANDING_AUTH_DISABLED ${OFFICE_DIR}/${CONFIG_FILE}: ${nepouziva} ` +
            `Schválenie advokáta sa nedá odovzdať súborom, ktorý vie zapísať aj agent.`,
        );
      }
      if (findings.length === 0 && problems.length === 0 && poverenie.length === 0) {
        return ok("OK — pamäť je konzistentná.");
      }
      const lines = [
        ...poverenie,
        ...problems,
        ...findings.map((f) => `${f.severity.toUpperCase()} ${f.code} ${f.recordId}: ${f.message}`),
      ];
      const hasError = scope.problems.length > 0 || findings.some((f) => f.severity === "error");
      return { code: hasError ? 1 : 0, out: lines.join("\n") };
    }

    case "retrofit": {
      // Sekcia bez markerov je advokátova; `sync` na nej zámerne končí konfliktom.
      // Retrofit je ten výslovný krok, na ktorý konflikt odkazuje.
      const bloky = retrofitStatusFile(dir, apply);
      if (bloky.length === 0) return ok("Nič na doplnenie — každá známa sekcia už markery má, alebo v súbore nie je.");
      return ok(
        `${apply ? "Doplnené" : "dry-run: doplnil by som"} markery do ${bloky.length} sekcií: ${bloky.join(", ")}` +
          `${apply ? ". Spusti sync." : ". Zapíš s --apply."}`,
      );
    }

    case "sync": {
      const scope = readScope(dir);
      if (scope.problems.length) return { code: 1, out: problemLines(scope.problems).join("\n") };
      const s = { records: scope.records, jurisdiction: scope.matter.jurisdiction };
      try {
        if (!apply) {
          const statusPath = join(dir, "_STATUS.md");
          const before = existsSync(statusPath) ? decodeText(readFileSync(statusPath)) : "";
          // Rovnaký resolver ako pri zápise — inak by náhľad hlásil zmenu,
          // ktorá vzniká len tým, že náhľad odkazy nepozná.
          const after = renderStatus(before, s.records, s.jurisdiction, statusLinkResolver(dir), documentLanguageFromCard(dir));
          const zmena = before === after ? "bez zmeny" : "_STATUS.md by sa zmenil";
          return ok(`dry-run: ${zmena}; INDEX.md by dostal ${riadkov(s.records.length)}. Zapíš s --apply.`);
        }
        syncProjections(dir);
        const klient = findClientDir(dir);
        return ok(
          `Zapísané: _STATUS.md, index.md a log.md (${zaznamov(s.records.length)})` +
            `${klient ? " + index.md a log.md u klienta" : ""}.`,
        );
      } catch (e) {
        // Konflikt sekcií je stav spisu, nie chyba programu — advokát dostane
        // vetu, čo urobiť, nie výpis interpretu.
        if (e instanceof RenderConflictError) return { code: 1, out: `KONFLIKT: ${e.message}` };
        if (e instanceof ProjectionWriteError) return { code: 1, out: `ODMIETNUTÉ: ${e.message}` };
        throw e;
      }
    }

    case "aml": {
      const scope = readScope(dir);
      const subjekty = scope.records.filter((r) => r.type === "subject");
      const preverenia = scope.records.filter((r) => r.type === "screening");
      const findings = validateStore(scope.records, { nameLeakSeverity: readNameLeakSeverity(findOfficeDir(dir)) });

      const lines: string[] = [
        ...problemLines(scope.problems),
        `Spis:   ${dir}`,
        `Klient: ${scope.clientDir ?? "— (subjekty nie sú na klientskej úrovni)"}`,
        "",
      ];

      if (subjekty.length === 0) {
        lines.push("Žiadne subjekty — AML evidencia je prázdna.");
        return { code: scope.problems.length ? 1 : 0, out: lines.join("\n") };
      }

      for (const raw of subjekty) {
        const r = maskRecord(raw);
        lines.push(`${r.id}  ${(r.role ?? "—").padEnd(12)} ${(r.person_type ?? "—").padEnd(4)} ${r.title}`);
        for (const key of ["birth_number", "birth_date", "id_document_number", "residence", "registry_id", "pep"]) {
          const v = (r as unknown as Record<string, unknown>)[key];
          if (typeof v === "string" && v !== "") {
            lines.push(`        ${fieldLabel(key, r.jurisdiction).padEnd(18)} ${v}`);
          }
        }
        const mine = preverenia.filter((p) => p.subject_ref === raw.id);
        // Preverenie sa vyžaduje pri klientovi, nie pri protistrane.
        if (mine.length === 0 && raw.role === "client") {
          const opora = SCREENING_PROVISION[raw.jurisdiction];
          lines.push(
            `        preverenie        — žiadne (preverenie klienta sa vyžaduje` +
              `${opora ? ` — ${opora}` : ""})`,
          );
        }
        for (const p of mine) {
          lines.push(
            `        preverenie        ${p.id}  ${p.check_date ?? "?"}  režim ${p.mode ?? "?"}` +
              `  riziko ${p.risk ?? "?"}  platí do ${p.valid_until ?? "?"}`,
          );
        }
        lines.push("");
      }

      const relevantne = findings.filter((f) => f.code.startsWith("AML_") || f.code.startsWith("SENSITIVE"));
      if (relevantne.length > 0) {
        lines.push("Nálezy:");
        for (const f of relevantne) {
          lines.push(`  ${f.severity.toUpperCase()} ${f.code} ${f.recordId}: ${f.message}`);
        }
      } else {
        lines.push("AML evidencia bez nálezov.");
      }
      return { code: scope.problems.length ? 1 : 0, out: lines.join("\n") };
    }

    case "write": {
      const file = flagValue(rest, "--file");
      const reason = flagValue(rest, "--reason");
      // Koord. #115: meno v argumente vie napísať aj agent, schválením preto nie je.
      if (rest.includes("--approve-as")) {
        return {
          code: 2,
          out:
            "Prepínač --approve-as sa už neprijíma: meno v argumente nie je schválenie advokáta. " +
            "Zápis do L1 a L3 okf-memory len navrhne (spusti write bez --apply a ukáž návrh advokátovi).",
        };
      }
      const expectedRevision = flagValue(rest, "--if-revision");
      if (rest.includes("--if-revision") && !expectedRevision) return { code: 2, out: "Prepínač --if-revision vyžaduje SHA256 z príkazu read." };

      if (!file || !reason) {
        return { code: 2, out: `Príkaz write vyžaduje --file a --reason.\n\n${USAGE}` };
      }
      if (!existsSync(file)) return { code: 2, out: `Súbor návrhu neexistuje: ${file}` };
      // Návrh z PowerShellu 5.1 býva v UTF-16 alebo s BOM.
      return writeRecord(dir, decodeText(readFileSync(file)), { reason, expectedRevision, apply, refresh: true });
    }

    case "init": {
      // Jurisdikcia ide z karty veci; prepínač ju iba prebíja. Default zo
      // switcha bol v SK spisoch častý omyl (N8).
      // Staršia karta veci bez jurisdikcie ju preberá z karty klienta, rovnako ako readStore.
      const zKarty = jurisdictionFromCard(dir);
      let language: DocumentLanguage | undefined;
      let zKlienta: Jurisdiction | undefined;
      try {
        language = documentLanguageFromCard(dir);
        zKlienta = zKarty ? undefined : jurisdictionFromClientCard(dir);
      } catch (error) { return { code: 2, out: error instanceof Error ? error.message : String(error) }; }
      const prepinac: Jurisdiction | undefined = rest.includes("--sk") ? "sk" : rest.includes("--cz") ? "cz" : undefined;
      const jurisdiction: Jurisdiction = prepinac ?? zKarty ?? zKlienta ?? "cz";
      const zdroj = prepinac
        ? "prepínač"
        : zKarty
          ? "karta veci"
          : zKlienta
            ? "karta klienta"
            : "predvolené";
      // Tichý default „cz" bol v SK spisoch častý omyl a české a slovenské
      // právo sa modeluje zvlášť. Bez výslovnej jurisdikcie sa spis nezakladá.
      if (zdroj === "predvolené") {
        return {
          code: 2,
          out:
            "Spis nemá jurisdikciu: uveď --cz alebo --sk, alebo `jurisdiction: cz|sk` " +
            "v karte veci (matter.md / spis.md). Bez nej sa pamäť nezaloží.",
        };
      }

      if (!apply) {
        return ok(
          `dry-run: založil by som adresár ${MEMORY_DIR}/ a BRAIN.md ` +
            `(jurisdikcia ${jurisdiction}, zdroj: ${zdroj}). Zapíš s --apply.`,
        );
      }
      mkdirSync(join(dir, MEMORY_DIR), { recursive: true });
      ensureBrain(dir, jurisdiction);
      // Kostru so všetkými blokmi dostane iba nová vec. Existujúci súbor je
      // advokátov a nerozširuje sa — to je zmysel MARKER_ONLY.
      const status = join(dir, STATUS_FILE);
      const kostra = !existsSync(status);
      if (kostra) writeFileSync(status, statusSkeleton(jurisdiction, language), "utf8");
      return ok(
        `Založené: ${MEMORY_DIR}/, BRAIN.md${kostra ? ` a ${STATUS_FILE} so všetkými blokmi` : ""} ` +
          `(jurisdikcia ${jurisdiction}, zdroj: ${zdroj}).`,
      );
    }

    default:
      return { code: 2, out: `Neznámy príkaz: ${cmd}\n\n${USAGE}` };
  }
}
