#!/usr/bin/env node
/**
 * LAWOSS: stráž proti aktívnemu spojeniu s Eigenweltom a analytike.
 *
 * Rozhodnutie MČ 5. 10. 2026: Eigenwelt nesmie byť akýmkoľvek spôsobom aktívne
 * pripojený na appku a analytika je vypnutá natrvalo. Skript beží v CI jobe
 * `legalwork-tests` (`.github/workflows/ci-tests.yml`) na každom PR a zlyhá, keď:
 *
 * 1. sa v kóde alebo konfigurácii objaví adresa Eigenweltu, PostHog, kľúč `phc_…`
 *    alebo iná známa telemetria mimo povoleného zoznamu `ALLOWED` nižšie
 *    (súbor → presné reťazce → dôvod, prečo je tam mŕtvy, vypnutý alebo len odkaz);
 * 2. sa vráti sťahovanie katalógu modelov (poistky v `managed-opencode.ts`,
 *    `engine-network.ts`, `embedded.ts`, pribalený katalóg a jeho balenie);
 * 3. sa dá analytika zapnúť alebo odoslať (`analytics.ts`, prepínače v UI);
 * 4. zmizne serverová poistka účtu Eigenwelt alebo skrytie jeho plôch v appke;
 * 5. buildnutý výstup (`apps/server/dist`, `apps/app/dist`, `apps/desktop/server`),
 *    ak existuje, obsahuje kľúč alebo adresu analytiky či katalógu Eigenweltu;
 * 6. sa modely stiahnu bez výslovného zapnutia: model OCR z huggingface.co bez voľby
 *    „Rozpoznávanie textu zo skenov (OCR)“ (`apps/server/src/lawoss/ocr-opt-in.ts`), alebo
 *    modely rečníkov pre prepis automaticky. Rozhodnutie MČ 5. 10. 2026: nič sa nesťahuje
 *    automaticky, ani pri štarte, ani pri prvom použití; OCR je voľba, ktorú advokát zapne;
 * 7. zdroj integrácií LegalWork nie je predvolene vypnutý, LegalMemory sa dá odkryť
 *    prepínačom, LegalQuants skenuje GitHub bez zapnutého zdroja alebo `constants.ts`
 *    prestane vystavovať katalógy, ktoré prepínač mení (rozhodnutie MČ 5. 10. 2026);
 * 8. sa zoznam pluginov alebo balíkov LAWOSS Marketplace vráti do kódu appky namiesto
 *    pribalenej kópie katalógu z marketplace;
 * 9. automatická sieť appky nie je len týždenná kontrola vydaní LAWOSS Marketplace
 *    (ADR 0015, MČ 5. 10. 2026): v `apps/server/src/lawoss/marketplace-updates.ts` presne
 *    adresy `api.github.com/repos/Omni-Legal-Products/lawoss-marketplace/…` a raw obsah toho
 *    repozitára, interval presne 7 dní, nikdy hneď pri štarte, nič neinštaluje; GitHub ani
 *    plánované sieťové volanie nikde inde v kóde LAWOSS a upozornenie v appke bez siete;
 * 10. sa v nastaveniach vráti prepínač „Aktualizovať zoznam modelov online“ (sťahovanie
 *    od Eigenweltu) alebo veta o pláne Eigenweltu „Sync, Plus alebo Pro“ v Oprávneniach
 *    nástrojov (`sandbox.sync_local` v SK/CS a prepis EN/DE v `terms.ts`; nález N-A7-15).
 *
 * Spolu s ňou beží stráž značky `check-branding.mjs` (LAWOSS namiesto LegalWork,
 * nemenný APP_IDENTIFIER, releasy forku), aby stačil jeden krok v CI.
 *
 * Použitie: `node lawoss/scripts/check-no-eigenwelt.mjs` (bez závislostí, Node 18+).
 * Postup pri upstream synci: `docs/upstream-sync-checklist.md`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { checkBranding } from "./check-branding.mjs";
import { CATALOG_PATH, validateCatalog } from "./update-models-catalog.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Čo sa hľadá v zdrojoch. Zhoda sa porovnáva malými písmenami. */
export const FORBIDDEN = /[a-z0-9.-]*eigenweltlabs\.com|[a-z0-9.-]*posthog\.com|posthog|phc_[a-z0-9]{20,}|sentry\.io|@sentry\/|segment\.(?:io|com)|mixpanel|amplitude\.com|bugsnag|datadoghq/gi;

/** Čo sa hľadá v buildnutom výstupe: len aktívne ciele, nie odkazy. */
export const FORBIDDEN_IN_BUILD = /phc_[a-z0-9]{20,}|i\.posthog\.com|models\.eigenweltlabs\.com/gi;

const SCANNED_ROOTS = ["apps", "packages", "lawoss", "scripts", ".github", "constants.json", "package.json"];
const SKIPPED_FILE = /\.(?:md|txt|png|jpe?g|gif|ico|icns|woff2?|ttf|otf|mp4|webm|webp|svg|pdf|docx|xlsx|pptx|zip|gz|wasm|onnx|node|lock)$/i;
const SKIPPED_PATH = /(?:\.test\.|\.spec\.|\/tests?\/|\/__tests__\/|\/fixtures?\/|\.e2e\.|\/node_modules\/|^lawoss\/models-catalog\/)/;

/**
 * Povolené výskyty: súbor → reťazce, ktoré v ňom smú byť, a dôvod. Nový súbor alebo
 * nový reťazec v známom súbore treba posúdiť a dopísať sem s dôvodom.
 */
export const ALLOWED = {
  "apps/app/src/react-app/domains/settings/pages/connector-overview.tsx": {
    matches: ["eigenweltlabs.com"],
    reason: "Upstream v0.3.9: len komentár s pôvodom obrázka; obrázok je pribalený (assets/integrations-watercolor.webp), appka nič nesťahuje.",
  },
  ".github/workflows/download-stats.yml": {
    matches: ["posthog"],
    reason: "Job beží len v eigenweltlabs/legalwork (podmienka if: github.repository).",
  },
  ".github/workflows/release-macos-aarch64.yml": {
    matches: ["eigenweltlabs.com"],
    reason: "Upstream release workflow, vo forku sa nespúšťa (vydáva sa cez alpha workflowy forku). Odkaz v poznámkach k vydaniu, nie spojenie appky.",
  },
  "scripts/release/report-download-stats.mjs": {
    matches: ["posthog", "eu.i.posthog.com", "phc_mvbq5pbmknzpmln6c6bmzb9yxqetf6bvspzba5vwrjfw"],
    reason: "Spúšťa ho len download-stats.yml, ktorý vo forku nebeží.",
  },
  "apps/app/src/app/constants.ts": {
    matches: ["eigenweltlabs.com"],
    reason: "Odkaz „Viac o LegalMemory“; LegalMemory je v HIDDEN_QUICK_CONNECT_SERVERS a isHiddenQuickConnect ho skryje aj pri zapnutom zdroji LegalWork.",
  },
  "apps/app/src/app/lib/eigenwelt-budget.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Odkaz na fakturáciu pri vyčerpanom pláne Eigenwelt; poskytovateľ eigenwelt je vypnutý v engine.",
  },
  "apps/app/src/app/lib/legalwork-server.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Komentár k typu odpovede servera.",
  },
  "apps/app/src/i18n/locales/cs.ts": { matches: ["eigenweltlabs.com"], reason: "Text nápovedy LegalMemory (skrytá plocha)." },
  "apps/app/src/i18n/locales/de.ts": { matches: ["eigenweltlabs.com"], reason: "Text nápovedy LegalMemory (skrytá plocha)." },
  "apps/app/src/i18n/locales/en.ts": { matches: ["eigenweltlabs.com"], reason: "Text nápovedy LegalMemory (skrytá plocha)." },
  "apps/app/src/i18n/locales/sk.ts": { matches: ["eigenweltlabs.com"], reason: "Text nápovedy LegalMemory (skrytá plocha)." },
  "apps/app/src/react-app/domains/connections/eigenwelt-entitlements.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Odkaz pre zobrazenie; dopyt je vypnutý, keď je skrytý eigenwelt-account, a server vráti prázdne pripojenie.",
  },
  "apps/app/src/react-app/domains/settings/pages/eigenwelt-account-view.tsx": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Záložka account je skrytá (HIDDEN_SETTINGS_TABS).",
  },
  "apps/app/src/react-app/domains/workspace/remote-workspace-diagnostics.ts": {
    matches: ["eigenweltlabs.com"],
    reason: "Kontaktný e-mail v texte chyby vzdialeného workspace (značka, nie spojenie).",
  },
  "apps/app/src/settings-preview.tsx": {
    matches: ["api.eigenweltlabs.com", "platform.eigenweltlabs.com"],
    reason: "Vývojový náhľad nastavení so statickými dátami, nie je v appke.",
  },
  "packages/legalwork-ui-mcp/package.json": { matches: ["eigenweltlabs.com"], reason: "Autor balíka upstreamu (metadáta)." },
  "apps/server/src/provider-model-catalog.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Predvolená adresa upstream sieťovej obnovy katalógu (#223); server ju nevolá (STRUCTURE server.ts: bez fetchProviderModelCatalog), obnova modelov číta pribalený katalóg.",
  },
  "apps/server/src/eigenwelt-auth.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Prihlásenie do Eigenweltu; bez LAWOSS_EIGENWELT_ACCOUNT=1 sa pripojenie nečíta a manifest nesťahuje.",
  },
  "apps/server/src/file-storage/oauth/box.ts": {
    matches: ["platform.eigenweltlabs.com"],
    reason: "Box je skrytý, kým firma nemá vlastný LEGALWORK_STORAGE_BOX_OAUTH_URL (storageOAuthProviderAllowed).",
  },
  "packages/types/src/eigenwelt-deployment.ts": {
    matches: ["platform.eigenweltlabs.com", "api.eigenweltlabs.com", "eu.platform.eigenweltlabs.com", "eu.api.eigenweltlabs.com", "us.platform.eigenweltlabs.com", "us.api.eigenweltlabs.com"],
    reason: "Upstream v0.3.26 zhrnul adresy Eigenweltu do jedného súboru (EU/US). Číta ich len eigenwelt-endpoints.ts pre účet Eigenwelt, ktorý LAWOSS bez LAWOSS_EIGENWELT_ACCOUNT=1 nečíta.",
  },
  "apps/app/src/react-app/domains/session/sidebar/support-contact-actions.tsx": {
    matches: ["eigenweltlabs.com"],
    reason: "Kontakt podpory upstreamu; zobrazí sa len prihlásenému účtu Eigenwelt (supportAccountQueryOptions) a ponuka podpory je skrytá (isCommercialSurfaceHidden(\"support\")).",
  },
  "apps/server/src/ris/client/ris-client.ts": {
    matches: ["eigenweltlabs.com"],
    reason: "Len reťazec User-Agent pri dopyte do rakúskeho RIS, ktorý spustí používateľ; nejde o spojenie s Eigenweltom. Kandidát na úpravu značky v ďalšom syncu.",
  },
  "scripts/dev-electron-regions.mjs": {
    matches: ["eu.platform.eigenweltlabs.com"],
    reason: "Vývojový skript upstreamu (pnpm dev:electron:regions), nie je súčasťou appky.",
  },
  "apps/server/src/systemone.ts": {
    matches: ["api.eigenweltlabs.com"],
    reason: "Popis spravovaného poskytovateľa SystemOne; volá sa len s tokenom účtu, ktorý LAWOSS nečíta.",
  },
  "apps/server/src/word-addin.ts": { matches: ["eigenweltlabs.com"], reason: "SupportUrl v manifeste doplnku Office (odkaz)." },
  "apps/server/src/opencode-plugins/legalwork-anthropic-tool-schema.ts": {
    matches: ["posthog"],
    reason: "Komentár: príklad MCP servera so zložitou schémou.",
  },
  "lawoss/scripts/update-models-catalog.mjs": {
    matches: ["models.eigenweltlabs.com"],
    reason: "Komentár, že zrkadlo Eigenweltu je ako zdroj zakázané.",
  },
  "lawoss/scripts/check-no-eigenwelt.mjs": {
    matches: [
      "posthog",
      "eigenweltlabs.com",
      "platform.eigenweltlabs.com",
      "api.eigenweltlabs.com",
      "eu.platform.eigenweltlabs.com",
      "eu.api.eigenweltlabs.com",
      "us.platform.eigenweltlabs.com",
      "us.api.eigenweltlabs.com",
      "models.eigenweltlabs.com",
      "eu.i.posthog.com",
      "phc_mvbq5pbmknzpmln6c6bmzb9yxqetf6bvspzba5vwrjfw",
      "sentry.io",
      "@sentry/",
      "segment.io",
      "mixpanel",
      "amplitude.com",
      "bugsnag",
      "datadoghq",
    ],
    reason: "Tento skript: vzory a povolený zoznam.",
  },
};

/** Štrukturálne poistky: súbor musí (ne)obsahovať daný vzor. */
export const STRUCTURE = [
  {
    file: "apps/server/src/managed-opencode.ts",
    must: [/import \{ lawossEngineEnv \} from "\.\/lawoss\/engine-network\.js";/, /const lawossEnv = lawossEngineEnv\(options\.inheritEnvironment === false \? \{\} : process\.env\);/, /\.\.\.lawossEnv,\s*\.\.\.\(options\.service \? \{\} : \{ OPENCODE_PASSWORD: password \}\),/],
    why: "Engine musí dostať poistky LAWOSS ako posledné (bez sťahovania katalógu, zdieľania a aktualizácie).",
  },
  {
    file: "apps/server/src/lawoss/engine-network.ts",
    must: [/OPENCODE_DISABLE_MODELS_FETCH: "1"/, /OPENCODE_DISABLE_SHARE: "1"/, /OPENCODE_DISABLE_AUTOUPDATE: "1"/, /OPENCODE_MODELS_PATH: catalog/],
    mustNot: [/OPENCODE_MODELS_URL\s*:/],
    why: "Prostredie enginu LAWOSS.",
  },
  {
    file: "apps/server/src/embedded.ts",
    mustNot: [/OPENCODE_MODELS_URL\s*:/, /startModelCatalogRelay/],
    why: "Desktop nesmie enginu posielať adresu katalógu ani spúšťať relay katalógu (upstream #230 sťahuje pri každom štarte).",
  },
  {
    file: "apps/server/src/server.ts",
    mustNot: [/\/model-catalog\/api\.json/, /fetchProviderModelCatalog\(/],
    why: "Server nesprístupňuje relay katalógu (upstream #223) a obnova modelov číta pribalený katalóg.",
  },
  {
    file: "apps/orchestrator/src/cli.ts",
    mustNot: [/OPENCODE_MODELS_URL:\s*options\.modelCatalogUrl\s*\?\?/, /modelCatalogUrl:\s*`/],
    why: "Orchestrator nesmie mať predvolený katalóg z Eigenweltu ani relay servera.",
  },
  {
    file: "apps/server/src/cli.ts",
    mustNot: [/OPENCODE_MODELS_URL\s*:/],
    why: "Samostatný server nesmie enginu posielať adresu katalógu.",
  },
  {
    file: "apps/desktop/electron-builder.yml",
    must: [/- from: \.\.\/\.\.\/lawoss\/models-catalog\s+to: lawoss-models/],
    why: "Zabalená appka musí niesť katalóg mimo app.asar.",
  },
  {
    file: "apps/app/src/app/lib/analytics.ts",
    must: [/export function isAnalyticsEnabled\(\): boolean \{\s*return false;\s*\}/, /export function isAnalyticsSending\(\): boolean \{\s*return false;\s*\}/, /export async function flushAnalytics\(\): Promise<void> \{\}/],
    mustNot: [/\bfetch\s*\(/, /sendBeacon/, /XMLHttpRequest/, /https?:\/\//, /phc_/i, /VITE_LEGALWORK_POSTHOG/],
    why: "Analytika nesmie mať kľúč, adresu ani sieťové volanie.",
  },
  {
    file: "apps/app/src/lawoss/feature-flags.ts",
    must: [
      /export const isAnalyticsChoiceHidden = \(\): boolean => true;/,
      ...["ai-plans", "firm-hub", "trial-notice", "premium-upsell", "eigenwelt-account", "eigenwelt-sign-in", "eigenwelt-trial", "wiki-team", "shared-projects", "calendar-subscription",
        // Upstream v0.3.0: osobný Assistant vyžaduje predplatné Eigenwelt Plus/Pro.
        "assistant"].map(
        (surface) => new RegExp(`HIDDEN_COMMERCIAL_SURFACES[\\s\\S]*"${surface}",[\\s\\S]*\\]\\);\\s*\\n\\s*export const isCommercialSurfaceHidden`),
      ),
      /HIDDEN_SETTINGS_TABS[\s\S]*"account",/,
      /export const isModelCatalogUpdatesHidden = \(\): boolean => true;/,
    ],
    why: "Prepínač analytiky, prepínač online katalógu modelov a plochy Eigenweltu ostávajú skryté.",
  },
  {
    file: "apps/app/src/react-app/domains/settings/pages/preferences-view.tsx",
    must: [/\{isModelCatalogUpdatesHidden\(\) \? null : <LayoutSectionItem>\s*<LayoutSectionItemHeader>\s*<LayoutSectionItemTitle>\{t\("settings\.model_catalog_updates"\)\}/],
    why: "Nastavenia > Súkromie neponúkajú mŕtvy prepínač sťahovania katalógu modelov od Eigenweltu (nález N-A7-15).",
  },
  ...["apps/app/src/i18n/locales/sk.ts", "apps/app/src/i18n/locales/cs.ts"].map((file) => ({
    file,
    must: [/"sandbox\.sync_local": "Ulo(?:žené|ženo) na tomto počítači\.",/],
    mustNot: [/"sandbox\.sync_local": "[^"]*\b(?:Eigenwelt|Sync|Plus|Pro)\b/],
    why: "Oprávnenia nástrojov neponúkajú plán Eigenweltu Sync, Plus alebo Pro (nález N-A7-15).",
  })),
  {
    file: "apps/app/src/lawoss/i18n/terms.ts",
    must: [/"sandbox\.sync_local": "Saved on this computer\.",/, /"sandbox\.sync_local": "Auf diesem Computer gespeichert\.",/],
    why: "EN a DE prepisujú upstream vetu o pláne Sync, Plus alebo Pro (nález N-A7-15).",
  },
  {
    file: "apps/app/src/lawoss/domains/onboarding/ai-step.tsx",
    mustNot: [/analyticsEnabled|onAnalyticsChange|lib\/analytics/, /<Switch/],
    why: "Onboarding LAWOSS nemá voľbu analytiky.",
  },
  {
    file: "apps/server/src/lawoss/commercial-services.ts",
    must: [/export const eigenweltAccountEnabled = \(env: NodeJS\.ProcessEnv = process\.env\): boolean =>\s*env\[EIGENWELT_ACCOUNT_ENV\] === "1";/],
    why: "Účet Eigenwelt je predvolene vypnutý.",
  },
  {
    file: "apps/server/src/eigenwelt-connection-store.ts",
    must: [/eigenweltAccountEnabled\(\) \? \(await connectionDb\(config\)\)\.get\(ACCOUNT_ROW_ID\) : undefined/],
    why: "Uložené pripojenie Eigenweltu sa bez zapnutia nečíta.",
  },
  {
    file: "apps/server/src/eigenwelt-paid-manifest.ts",
    must: [/if \(!eigenweltAccountEnabled\(\)\) return null;/],
    why: "Platený manifest Eigenweltu sa bez zapnutia nečíta.",
  },
  {
    file: "apps/server/src/eigenwelt-auth.ts",
    must: [/if \(!eigenweltAccountEnabled\(\)\) throw new Error\(EIGENWELT_ACCOUNT_DISABLED_MESSAGE\);/],
    why: "Manifest Eigenweltu sa bez zapnutia nesťahuje.",
  },
  {
    file: "apps/server/src/legalwork-runtime-config.ts",
    must: [/\.\.\.\(eigenweltAccountEnabled\(\) \? \[\] : \[EIGENWELT_PROVIDER_ID\]\)/],
    why: "Engine má poskytovateľa eigenwelt vypnutého.",
  },
  {
    file: "apps/server/src/lawoss/commercial-services.ts",
    must: [/env\[EIGENWELT_FIRM_SERVICES_ENV\] === "1"/, /id !== "box" \|\| Boolean\(env\.LEGALWORK_STORAGE_BOX_OAUTH_URL\?\.trim\(\)\)/],
    why: "Firemné služby a Box broker Eigenweltu ostávajú vypnuté.",
  },
  {
    file: ".github/workflows/download-stats.yml",
    must: [/if: github\.repository == 'eigenweltlabs\/legalwork'/],
    why: "Štatistiky stiahnutí sa z forku neposielajú.",
  },
  // Modely sa nesťahujú bez výslovného zapnutia (rozhodnutie MČ 5. 10. 2026): OCR je voľba advokáta.
  {
    file: "apps/server/src/config.ts",
    must: [/autoDownloadOcr: parseBoolean\(process\.env\.LEGALWORK_OCR_AUTO_DOWNLOAD\) \?\? fileConfig\.autoDownloadOcr \?\? false,/],
    why: "Server pri štarte nesťahuje model OCR; ani zapnuté autoDownloadOcr nič nestiahne bez voľby OCR (LawossOcrManager).",
  },
  {
    file: "apps/server/src/server.ts",
    must: [/const ocr = new LawossOcrManager\(/, /if \(config\.autoDownloadOcr && !config\.readOnly\) void ocr\.downloadDefaultIfNeeded\(\);/],
    mustNot: [/new OcrManager\(/, /\b(?:prepareSmallModel|prepareLayoutModel|prepareQualityModel|downloadModelAsset)\s*\(/],
    why: "Server používa LawossOcrManager, ktorý bez zapnutej voľby OCR odmietne každé sťahovanie (route, štart, prvé použitie).",
  },
  {
    file: "apps/server/src/lawoss/ocr-opt-in.ts",
    must: [
      /Reflect\.get\(value, "enabled"\) === true/,
      /override async install\(id: string, automatic = false\) \{\n\s*await requireOcrEnabled\(this\.runtime\.root\);/,
      /override downloadDefaultIfNeeded\(\) \{\n\s*return ocrEnabledNow\(this\.runtime\.root\) \? super\.downloadDefaultIfNeeded\(\) : Promise\.resolve\(\);/,
      /export async function downloadLocalOcrModel\(ocr: OcrManager\) \{\n\s*await requireOcrEnabled\(ocr\.runtime\.root\);/,
    ],
    why: "Voľba OCR je predvolene vypnutá a bez nej LawossOcrManager ani tlačidlo v nastaveniach nič nestiahnu.",
  },
  {
    file: "apps/server/src/lawoss/ocr-on-demand.ts",
    must: [/export async function firstUseOcrDownload\([^)]*\)[^{]*\{\n(?:\s*\/\/[^\n]*\n)?\s*await requireOcrEnabled\(ocr\.runtime\.root\);/],
    why: "Prvé použitie stiahne model len so zapnutou voľbou OCR.",
  },
  {
    file: "apps/server/src/document-preparation/service.ts",
    must: [
      /from "\.\.\/lawoss\/ocr-opt-in\.js";/,
      /if \(!await ocrEnabled\(ocr\.runtime\.root\)\) return textLayerSnapshot\(\);[\s\S]*await firstUseOcrDownload\(ocr, engine\)/,
      /\} else if \(selected\.textOnly\) \{/,
      /await selected\.download\?\.wait\(job\.controller\.signal\)/,
    ],
    why: "Bez zapnutého OCR príprava dokumentu číta len textovú vrstvu (bez OCR, modelu rozloženia a sťahovania); so zapnutým sa model stiahne pri prvom použití.",
  },
  {
    file: "apps/app/src/react-app/shell/settings-route.tsx",
    must: [/ocrView=\{<LawossOcrSettings /],
    mustNot: [/<OcrSettingsSection /],
    why: "Nastavenia OCR začínajú voľbou LAWOSS; upstream sekcia so sťahovaním sa ukáže až pri zapnutom OCR.",
  },
  {
    file: "apps/app/src/lawoss/domains/settings/ocr-opt-in-section.tsx",
    must: [/\{view\?\.enabled && client \? <OcrSettingsSection /],
    why: "Upstream tlačidlá na stiahnutie modelov sa ukážu až pri zapnutej voľbe OCR.",
  },
  {
    file: "apps/app/src/react-app/domains/recorder/recorder-store.ts",
    must: [/ensureDiarizationReady: async \(\) => \{[^}]*await get\(\)\.downloadDiarization\(\);/],
    mustNot: [/get\(\)\.ensureDiarizationReady\(\)/, /get\(\)\.downloadDiarization\(\)[\s\S]*get\(\)\.downloadDiarization\(\)/],
    why: "Modely rozpoznania rečníkov sa nesťahujú automaticky, ani pri štarte appky, ani pri nahrávaní (jediné volanie je v nevolanom ensureDiarizationReady).",
  },
];

// Zdroje integrácií (MČ 5. 10. 2026): LAWOSS predvolený, LegalWork voliteľný a predvolene vypnutý, LegalMemory nikdy.
STRUCTURE.push(
  {
    file: "apps/app/src/lawoss/feature-flags.ts",
    must: [
      /HIDDEN_QUICK_CONNECT_SERVERS: ReadonlySet<string> = new Set<string>\(\[[^\]]*"legalmemory",[^\]]*\]\);/,
      /export const isHiddenQuickConnect = \(serverName: string\): boolean =>\s*HIDDEN_QUICK_CONNECT_SERVERS\.has\(serverName\) \|\|\s*\(!LAWOSS_QUICK_CONNECT_ALLOWLIST\.has\(serverName\) && !isLegalworkSourceEnabled\(\)\);/,
      /export const isLegalQuantsHidden = \(\): boolean => !isLegalworkSourceEnabled\(\);/,
    ],
    mustNot: [/LAWOSS_QUICK_CONNECT_ALLOWLIST[^=]*=\s*new Set<string>\(\[[^\]]*"legalmemory"/],
    why: "LegalMemory je skrytý bez ohľadu na prepínač; upstream položky len z allowlistu LAWOSS alebo so zapnutým zdrojom LegalWork; LegalQuants len so zdrojom.",
  },
  {
    file: "apps/app/src/lawoss/domains/integrations/legalwork-source.ts",
    must: [
      /const ENABLED_VALUE = "on";/,
      /return storage\(\)\?\.getItem\(LEGALWORK_SOURCE_STORAGE_KEY\) === ENABLED_VALUE;\s*\} catch \{\s*return false;/,
      /export const LEGALWORK_SOURCE_OFFERED = false;/,
      /let enabled = LEGALWORK_SOURCE_OFFERED && read\(\);/,
    ],
    mustNot: [/\bfetch\s*\(/, /https?:\/\//, /^import /m],
    why: "Zdroj LegalWork je predvolene vypnutý (chýbajúca alebo iná hodnota = vypnuté) a voľba nevolá sieť. V alfe sa neponúka vôbec (MČ 2. 11. 2026).",
  },
  {
    file: "apps/app/src/lawoss/domains/integrations/legalwork-source-sync.ts",
    must: [/MCP_QUICK_CONNECT_ALL\.filter\(\(entry\) => !isHiddenQuickConnect\(entry\.serverName \?\? ""\)\)/],
    mustNot: [/\bfetch\s*\(/, /https?:\/\//, /connectMcp|probeMcp|scanGithubSkills/],
    why: "Prepnutie zdroja len zobrazí alebo skryje položky; nič nepripája, neskúša ani neskenuje.",
  },
  {
    file: "apps/app/src/lawoss/domains/integrations/integration-sources-card.tsx",
    mustNot: [/\bfetch\s*\(/, /useQuery/, /https?:\/\//],
    why: "Karta zdrojov nevolá sieť ani server.",
  },
  {
    file: "apps/app/src/app/constants.ts",
    must: [
      /export const MCP_QUICK_CONNECT: McpDirectoryInfo\[\] = MCP_QUICK_CONNECT_ALL\.filter\(\s*\(entry\) => !isHiddenQuickConnect\(entry\.serverName \?\? ""\),\s*\);/,
      /export const LEGALWORK_EXTENSION_CATALOG = MCP_QUICK_CONNECT\.filter\(/,
    ],
    why: "Katalóg rýchleho pripojenia ide cez isHiddenQuickConnect a ostáva meniteľné pole, ktoré prepínač zdroja LegalWork prepisuje na mieste.",
  },
  {
    file: "apps/app/src/react-app/domains/settings/pages/legalquants-import.tsx",
    must: [/if \(!useLegalworkSource\(\)\) return null;\s*return <>[\s\S]*<LegalQuantsImportModal /],
    why: "LegalQuants (sken GitHubu pri otvorení) sa bez zapnutého zdroja LegalWork nevykreslí.",
  },
  {
    file: "apps/app/src/lawoss/domains/marketplace/catalog.ts",
    must: [/import snapshotJson from "\.\/marketplace-snapshot\.json";/],
    mustNot: [/"(?:slovlex|orsr|judikaty|kalkulacky|ruz|rpo|crz|ov|rpvs|ru|disq|uvo|cz-agents|eurlex-celex|fs-opendata-mcp|google-workspace-gog)"/, /\bfetch\s*\(/],
    why: "Zoznam pluginov, kategórie a balíky nesie LAWOSS Marketplace (pribalená kópia marketplace-snapshot.json), nie kód appky; katalóg nič nesťahuje.",
  },
  {
    file: "apps/app/src/lawoss/domains/marketplace/base-pack.ts",
    mustNot: [/"(?:slovlex|orsr|judikaty|kalkulacky|ruz|rpo|cz-agents|eurlex-celex)"/],
    why: "Odporúčané balíky (SK základ, CZ základ) sú definované v marketplace, nie v kóde appky.",
  },
  {
    file: "apps/app/src/react-app/domains/settings/pages/workflows-view.tsx",
    // Upstream v0.2.18: LegalQuants je voľba v dialógu importu (onImportLegalQuants).
    must: [/onImportLegalQuants=\{isLegalQuantsHidden\(\) \? undefined : \(\) => setLegalQuantsOpen\(true\)\}/],
    why: "Položka LegalQuants v importe Workflows sa bez zdroja LegalWork neponúka.",
  },
);

// LAWOSS Marketplace (ADR 0015, MČ 5. 10. 2026): jediná automatická sieť je týždenná kontrola vydaní.
export const MARKETPLACE_CHECK_FILE = "apps/server/src/lawoss/marketplace-updates.ts";
/** Jediné adresy v module kontroly: API, raw obsah a adresa pluginu na inštaláciu (po kliknutí). */
export const MARKETPLACE_CHECK_URLS = [
  "https://api.github.com",
  "https://raw.githubusercontent.com",
  "https://github.com/${MARKETPLACE_OWNER}/${MARKETPLACE_REPO}/tree/${sha}/${path}",
];
const GITHUB_HOSTS = /api\.github\.com|raw\.githubusercontent\.com/;
const SCHEDULED = /\bset(?:Interval|Timeout)\s*\(/;
const NETWORK_CALL = /(?<![\w.])fetch\s*\(|\bfetchImpl\s*\(/;
// This exact typed async adapter signature declares an RPC method, not a
// global fetch call. Mask only its name: scan its entire body and the rest
// of the file normally, including any real unqualified fetch/fetchImpl.
const TYPED_RPC_FETCH_DECLARATION = /^([ \t]*async[ \t]+)fetch(?=[ \t]*\([ \t]*request[ \t]*:[ \t]*Request[ \t]*\)[ \t]*:[ \t]*Promise<Response>[ \t]*\{)/gm;
const hasNetworkCall = text => NETWORK_CALL.test(text.replace(TYPED_RPC_FETCH_DECLARATION, "$1     "));


STRUCTURE.push(
  {
    file: MARKETPLACE_CHECK_FILE,
    must: [
      /const DEFAULT_API_BASE = "https:\/\/api\.github\.com";/,
      /const DEFAULT_RAW_BASE = "https:\/\/raw\.githubusercontent\.com";/,
      /export const MARKETPLACE_OWNER = "Omni-Legal-Products";/,
      /export const MARKETPLACE_REPO = "lawoss-marketplace";/,
      /return `\$\{apiBase\(\)\}\/repos\/\$\{MARKETPLACE_OWNER\}\/\$\{MARKETPLACE_REPO\}\/\$\{path\}`;/,
      /return `\$\{rawBase\(\)\}\/\$\{MARKETPLACE_OWNER\}\/\$\{MARKETPLACE_REPO\}\/\$\{encodeURIComponent\(sha\)\}\/\$\{path\}`;/,
      /export const WEEKLY_CHECK_INTERVAL_MS = 7 \* 24 \* 60 \* 60 \* 1000;/,
      /if \(!state\.weeklyCheck\) return false;\s*const since = state\.lastCheckedAt \?\? state\.anchorAt;\s*return since !== null && now - since >= WEEKLY_CHECK_INTERVAL_MS;/,
      /if \(state\.anchorAt === null && state\.lastCheckedAt === null\) \{[^}]*\}\)\);\s*return "anchored";\s*\}\s*if \(!isWeeklyCheckDue\(state, now\(\)\)\) return "idle";/,
      /const first = setTimeout\(\(\) => \{\s*tick\(\);\s*interval = setInterval\(tick, EVALUATION_PERIOD_MS\);/,
      /if \(config\.readOnly \|\| process\.env\.LAWOSS_MARKETPLACE_WEEKLY_CHECK === "0"\) return \(\) => undefined;/,
    ],
    mustNot: [/\b(?:installCloudPlugin|installGlobalPlugin|updateGlobalPlugin|resolveClaudePluginBundle)\b/, /\bimport\b[^;]*marketplace-global/],
    why: "Týždenná kontrola LAWOSS Marketplace ide len na lawoss-marketplace na GitHube, raz za 7 dní, nie hneď pri štarte, dá sa vypnúť a nič neinštaluje.",
  },
  {
    file: "apps/server/src/server.ts",
    // v0.3.26: upstream spúšťa plánovače až po štarte servera v jednom zozname producerStops, ktorý stop() zastaví.
    must: [/\/\/ LAWOSS: týždenná kontrola vydaní LAWOSS Marketplace[^\n]*\n(?:[^\n]*\n){0,3}?[^\n]*\(\) => startWeeklyMarketplaceCheck\(config\)\]\) producerStops\.push\(start\(\)\);/],
    why: "Plánovač kontroly sa spúšťa raz, v startServer, a v stop() sa zastaví (producerStops).",
  },
  {
    file: "apps/server/src/lawoss/marketplace-global.ts",
    must: [/const PLUGIN_URL = new RegExp\(`\^https:\/\/github\\\\\.com\/\$\{MARKETPLACE_OWNER\}\/\$\{MARKETPLACE_REPO\}\/tree\/\[a-f0-9\]\{40\}\/plugins\/\[a-z0-9-\]\+\$`\);/],
    why: "Pre všetkých klientov sa inštaluje len z LAWOSS Marketplace, z pripnutého commitu.",
  },
  {
    file: "apps/app/src/lawoss/domains/marketplace/update-notifier.tsx",
    mustNot: [/\.check\(/, NETWORK_CALL],
    why: "Upozornenie v appke číta len uložený výsledok kontroly na lokálnom serveri; samo nekontroluje a nič neinštaluje.",
  },
  {
    file: "apps/app/src/lawoss/domains/marketplace/use-lawoss-marketplace.ts",
    must: [/if \(options\.checkOnOpen\) void refresh\(\)\.then\(\(\) => check\("open"\)\);/],
    why: "Kontrola pri otvorení len v LAWOSS Marketplace (checkOnOpen).",
  },
  {
    file: "apps/app/src/lawoss/domains/marketplace/marketplace-offer.tsx",
    mustNot: [/checkOnOpen/, /\.check\(/],
    why: "Ponuka na konci onboardingu pri otvorení nejde na sieť; inštaluje až tlačidlom.",
  },
);

/** Adresy a plánovanie v module kontroly vydaní LAWOSS Marketplace. */
export function checkMarketplaceNetwork(root) {
  const text = readText(root, MARKETPLACE_CHECK_FILE);
  if (text === null) return [`${MARKETPLACE_CHECK_FILE}: chýba.`];
  const problems = [];
  for (const url of new Set(text.match(/https?:\/\/[^\s"'`)]*(?:\$\{[^}]*\}[^\s"'`)]*)*/g) ?? [])) {
    if (!MARKETPLACE_CHECK_URLS.includes(url)) problems.push(`${MARKETPLACE_CHECK_FILE}: nepovolená adresa „${url}“. Kontrola smie ísť len na lawoss-marketplace na GitHube.`);
  }
  if ((text.match(/\bsetTimeout\s*\(/g) ?? []).length !== 1 || (text.match(/\bsetInterval\s*\(/g) ?? []).length !== 1) {
    problems.push(`${MARKETPLACE_CHECK_FILE}: plánovač smie mať presne jeden setTimeout (prvé vyhodnotenie) a jeden setInterval (hodinové porovnanie času).`);
  }
  if (/(?<![\w.])fetch\s*\(/.test(text)) problems.push(`${MARKETPLACE_CHECK_FILE}: sieť len cez fetchImpl v checkMarketplaceRelease.`);
  return problems;
}

/** Zapnutie sťahovania modelu OCR pri štarte v kóde (mimo testov). Používateľ ho smie zapnúť len sám. */
export const MODEL_DOWNLOAD_AT_STARTUP = /LEGALWORK_OCR_AUTO_DOWNLOAD\s*[:=]\s*["'`]?(?:1|true)\b|autoDownloadOcr\s*[:=]\s*true\b/;

/**
 * Volania, ktoré sťahujú modely, a súbory, kde smú byť. Server: len upstream inštalátor OCR
 * za `OcrManager.install()` (v serveri `LawossOcrManager`). Appka: sťahovanie OCR len
 * z nastavení OCR, modely rečníkov nikde automaticky.
 */
export const MODEL_DOWNLOAD_CALLS = [
  { pattern: /\b(?:prepareSmallModel|prepareLayoutModel|prepareQualityModel|downloadModelAsset)\s*\(/, files: ["apps/server/src/ocr/models.ts", "apps/server/src/ocr/runtime.ts", "apps/server/src/ocr/llama.ts"] },
  { pattern: /\bruntime\.install(?:Layout)?\s*\(/, files: ["apps/server/src/ocr/manager.ts"] },
  { pattern: /\b(?:installOcrEngine|downloadLawossOcrModel)\s*\(/, files: ["apps/app/src/app/lib/legalwork-server.ts", "apps/app/src/react-app/domains/settings/pages/ocr-settings-section.tsx", "apps/app/src/lawoss/domains/settings/ocr-opt-in-section.tsx"] },
  { pattern: /\.ensureDiarizationReady\s*\(|\b(?:audioDiarizationDownload|downloadDiarization)\s*\(\s*\)/, files: ["apps/app/src/react-app/domains/recorder/recorder-store.ts", "apps/app/src/app/lib/desktop.ts"] },
];

/** UI, ktoré renderuje prepínač analytiky, musí byť za `isAnalyticsChoiceHidden()`. */
const ANALYTICS_TOGGLE_KEYS = /t\("(?:settings\.analytics_toggle|welcome\.analytics_aria|welcome\.analytics_body)"\)/;

function trackedFiles(root) {
  const output = execFileSync("git", ["ls-files", "-z", "--", ...SCANNED_ROOTS], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return output.split("\0").filter(Boolean);
}

function readText(root, file) {
  try {
    const buffer = readFileSync(join(root, file));
    if (buffer.includes(0)) return null;
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

/** Vráti zoznam problémov; prázdny zoznam znamená v poriadku. */
export function checkSources(root, files) {
  const problems = [];
  for (const file of files) {
    const path = file.split(sep).join("/");
    if (SKIPPED_FILE.test(path) || SKIPPED_PATH.test(path)) continue;
    const text = readText(root, file);
    if (text === null) continue;
    const found = new Set([...text.matchAll(FORBIDDEN)].map((match) => match[0].toLowerCase()));
    const allowed = new Set(ALLOWED[path]?.matches ?? []);
    for (const match of found) {
      if (!allowed.has(match)) problems.push(`${path}: nepovolený výskyt „${match}“ (Eigenwelt, PostHog alebo telemetria). Ak je to len mŕtvy kód alebo odkaz, doplň ho s dôvodom do ALLOWED.`);
    }
    if (path.startsWith("apps/app/src/") && ANALYTICS_TOGGLE_KEYS.test(text) && !text.includes("isAnalyticsChoiceHidden()")) {
      problems.push(`${path}: renderuje prepínač analytiky bez isAnalyticsChoiceHidden().`);
    }
    if (/^(?:apps|packages)\//.test(path) && MODEL_DOWNLOAD_AT_STARTUP.test(text)) {
      problems.push(`${path}: zapína sťahovanie modelu OCR pri štarte. Model sa sťahuje len po zapnutí OCR (apps/server/src/lawoss/ocr-opt-in.ts).`);
    }
    if (/^apps\/(?:server|app)\/src\/lawoss\//.test(path) && path !== MARKETPLACE_CHECK_FILE) {
      if (GITHUB_HOSTS.test(text)) problems.push(`${path}: adresa GitHub API alebo raw obsahu mimo ${MARKETPLACE_CHECK_FILE}. Jediná automatická sieť je týždenná kontrola LAWOSS Marketplace.`);
      if (SCHEDULED.test(text) && hasNetworkCall(text)) problems.push(`${path}: plánované sieťové volanie (časovač a fetch). Jediná automatická sieť je týždenná kontrola LAWOSS Marketplace.`);
    }
    if (/^apps\/(?:server|app)\/src\//.test(path)) {
      for (const { pattern, files: allowed } of MODEL_DOWNLOAD_CALLS) {
        if (!allowed.includes(path) && pattern.test(text)) problems.push(`${path}: volá sťahovanie modelu (${pattern}). OCR sa sťahuje len po zapnutí voľby cez LawossOcrManager (apps/server/src/lawoss/ocr-opt-in.ts), modely rečníkov nikdy automaticky.`);
      }
    }
  }
  return problems;
}

export function checkStructure(root) {
  const problems = [];
  for (const rule of STRUCTURE) {
    const text = readText(root, rule.file);
    if (text === null) {
      problems.push(`${rule.file}: chýba. ${rule.why}`);
      continue;
    }
    for (const pattern of rule.must ?? []) {
      if (!pattern.test(text)) problems.push(`${rule.file}: chýba ${pattern}. ${rule.why}`);
    }
    for (const pattern of rule.mustNot ?? []) {
      if (pattern.test(text)) problems.push(`${rule.file}: obsahuje ${pattern}. ${rule.why}`);
    }
  }
  return problems;
}

export function checkCatalog(path = CATALOG_PATH) {
  try {
    return validateCatalog(JSON.parse(readFileSync(path, "utf8"))).map((problem) => `${relative(REPO_ROOT, path)}: ${problem}`);
  } catch (error) {
    return [`${relative(REPO_ROOT, path)}: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* walk(path);
    } else if (/\.(?:m?js|cjs|json|html)$/.test(entry.name) && !/\.test\./.test(entry.name) && statSync(path).size < 32 * 1024 * 1024) {
      yield path;
    }
  }
}

/** Buildnutý výstup, ak existuje (CI ho na Linuxe vytvorí pred týmto krokom). */
export function checkBuild(root, dirs = ["apps/server/dist", "apps/app/dist", "apps/desktop/server"]) {
  const problems = [];
  for (const dir of dirs) {
    const absolute = join(root, dir);
    if (!existsSync(absolute)) continue;
    for (const file of walk(absolute)) {
      const text = readFileSync(file, "utf8");
      for (const match of new Set([...text.matchAll(FORBIDDEN_IN_BUILD)].map((item) => item[0].toLowerCase()))) {
        problems.push(`${relative(root, file)}: buildnutý výstup obsahuje „${match}“.`);
      }
    }
  }
  return problems;
}

export function checkRepo(root = REPO_ROOT) {
  return [
    ...checkSources(root, trackedFiles(root)),
    ...checkStructure(root),
    ...checkMarketplaceNetwork(root),
    ...checkCatalog(join(root, "lawoss", "models-catalog", "api.json")),
    ...checkBuild(root),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const guards = [
    ["LAWOSS stráž Eigenweltu a analytiky", checkRepo()],
    ["LAWOSS stráž značky", checkBranding()],
  ];
  for (const [name, problems] of guards) {
    if (problems.length) console.error(`${name}: ${problems.length} problémov\n${problems.map((line) => `  - ${line}`).join("\n")}`);
    else console.log(`${name}: v poriadku.`);
  }
  if (guards.some(([, problems]) => problems.length)) {
    console.error("Postup: docs/upstream-sync-checklist.md");
    process.exit(1);
  }
}
