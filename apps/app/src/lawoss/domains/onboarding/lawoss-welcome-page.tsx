/** @jsxImportSource react */
import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, FileWarning, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { normalizeDirectoryPath } from "@/app/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/i18n/use-locale";
import { LANGUAGE_OPTIONS, setLanguagePreference, t, type Language } from "@/i18n";
import type {
  ClientType,
  DocumentLanguage,
  ExistingClientMode,
  MatterKind,
  OnboardingApi,
  OnboardingApplyResult,
  OnboardingPlanRequest,
  OnboardingPreview,
  OnboardingProfile,
  OnboardingStep,
} from "./api";
import {
  readPendingOnboarding,
  writePendingOnboarding,
  DEFAULT_ONBOARDING_PROGRESS,
  needsOkfAcknowledgement,
  okfChoice,
  patchOnboardingProgress,
  readOnboardingProgress,
  visibleOnboardingStep,
  visibleOnboardingSteps,
  type FoundChoice,
  type WizardConnected,
} from "./onboarding-state";
import { OnboardingAiPanel, useOnboardingModel } from "./ai-step";
import { changeOrgPolicySetting, useOrgPolicy } from "@/react-app/domains/connections/org-policy";
import { wizardText } from "./wizard/wizard-text";
import { WizardProgress } from "./wizard/wizard-frame";
import { OfficeStep } from "./wizard/office-step";
import { AssistantStep } from "./wizard/assistant-step";
import { AgentModeSection } from "./wizard/agent-mode-section";
import { agentSummary, useAgentMode, type AgentModeApi, type FirmPermissions } from "./wizard/agent-mode";
import { MarketplaceOffer } from "../marketplace/marketplace-offer";
import { ReadyStep, type ReadyStepProps } from "./wizard/ready-step";
import { readyChatClient } from "./wizard/ready-model";
import { ConnectedTree, WizardConnectedView } from "./wizard/found-step";
import { createWizardFlow, wizardResume } from "./wizard/wizard-flow";
import { clearOnboardingReturn, markOnboardingReturn } from "./wizard/return-link";
import { markOnboardingCompleted, openingStep, resumeFound } from "./resume";
import { visibleExistingClientModes } from "../../feature-flags";
import { clientTitleOf, resolveOpenClient, type OpenClientReader } from "../../okf/open-client";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { readActiveWorkspaceId } from "@/react-app/shell/session-memory";
import { scopeWindowTitle } from "./window-title";
import { workspaceProjectRoute } from "@/react-app/shell/workspace-routes";
import { LawossWordmark } from "../../shell/wordmark";
import lawossMark from "../../../../../../lawoss/brand/lawoss-mark.svg";
import "./onboarding.css";
import { TriageEntry } from "../roztriedenie/triage-entry";
import type { TriageClient } from "../roztriedenie/api";
import { FolderStep, ScreenHead } from "./folder-step";
import { FoundScreen, OkfNotice } from "./found-screen";
import { FRESH_OFFICE_COMPLETION } from "./found-flow";
import type { ClientChatOutcome, ClientChatRequest } from "./client-chat";
import { foundText } from "./found-text";
import { unquotedTypedPath } from "./typed-paths";
import { movedClientActions, onboardingErrorMessage, onboardingRefusalAction } from "./onboarding-errors";
import { linkMovedClient, movedClientChoice, type MovedClientChoice } from "../../okf/moved-folder";
import { revealError } from "./reveal-error";

export { onboardingErrorMessage };


/** Názvy priečinka kancelárie, ktorého `Klienti` ležia vedľa neho (nie vo vnútri). */
const OFFICE_FOLDER_NAMES: ReadonlySet<string> = new Set(["office", "_kancelaria"]);

/**
 * Priečinok klientov, ktorý krok klienta predvyplní. Pre koreň kancelárie (`Office`, `_kancelaria`)
 * je to `<rodič>/Klienti` (založenie kancelárie vytvorí `Office` aj `Klienti` vedľa seba,
 * `client_path: "Klienti/*"`), pre koreň praxe `<koreň>/Klienti`. Oddeľovač ostáva podľa vstupu.
 * Bez kancelárie alebo bez oddeľovača ostane prázdny.
 */
export function clientsFolderOf(officeRoot: string | undefined): string {
  const root = officeRoot?.trim().replace(/[\\/]+$/, "");
  if (!root) return "";
  const cut = Math.max(root.lastIndexOf("/"), root.lastIndexOf("\\"));
  if (cut < 0) return "";
  const separator = root[cut];
  const isOffice = OFFICE_FOLDER_NAMES.has(root.slice(cut + 1).toLowerCase());
  return `${isOffice ? root.slice(0, cut) : root}${separator}Klienti`;
}

const today = () => new Date().toISOString().slice(0, 10);
const documentLanguage = (language: Language): DocumentLanguage =>
  language === "de" ? "en" : language;
const text: Record<Language, Record<string, string>> = {
  en: {
    title: "Set up your practice",
    identity: "You and jurisdiction",
    ai: "Data and AI",
    folder: "Folder",
    client: "First client",
    matter: "First matter",
    back: "Back",
    skip: "Skip for now",
    save: "Save and continue",
    preview: "Preview changes",
    apply: "Confirm and apply",
    lawyer: "Your name",
    jurisdiction: "Jurisdiction",
    language: "Interface language",
    new: "Create new",
    existing: "Connect existing",
    parent: "Parent folder",
    name: "Name",
    aiText:
      "The assistant answers through a model you connect in the AI settings. Onboarding does not create a separate AI configuration.",
    type: "Client type",
    company: "Company",
    jurisdictionSk: "Slovakia",
    jurisdictionCz: "Czech Republic",
    person: "Person",
    mode: "How to connect the folder",
    convert: "Add helper files to the folder",
    map: "Map without writing",
    trial_clone: "Try on a copy (recommended)",
    memory: "Relative existing memory path",
    anchor: "Identity text found in that file",
    area: "Area",
    subject: "Subject (optional)",
    withoutSubject: "Without subject",
    existingSubject: "Existing subject",
    newSubject: "Create a subject",
    kind: "Matter type",
    contentious: "Case (contentious)",
    non_contentious: "Matter (non-contentious)",
    mapHelp:
      "Mapping stays read-only. Both fields are required and must refer to existing client memory.",
    trial: "This is a copy of the client folder. Confirm before creating work in it.",
    trialConfirm:
      "I understand this copy is not the original client folder.",
    changes: "Planned changes",
    done: "Your practice is ready. Add clients and matters later from the sidebar or Settings.",
    error: "This step could not be completed.",
  },
  sk: {
    title: "Nastavte svoju prax",
    identity: "Vy a jurisdikcia",
    ai: "Dáta a AI",
    folder: "Priečinok",
    client: "Prvý klient",
    matter: "Prvý prípad",
    back: "Späť",
    skip: "Teraz preskočiť",
    save: "Uložiť a pokračovať",
    preview: "Náhľad zmien",
    apply: "Potvrdiť a vykonať",
    lawyer: "Vaše meno",
    jurisdiction: "Jurisdikcia",
    language: "Jazyk rozhrania",
    new: "Vytvoriť nového",
    existing: "Pripojiť existujúceho",
    parent: "Nadradený priečinok",
    name: "Názov",
    aiText:
      "Asistent odpovedá cez model, ktorý pripojíte v nastaveniach AI. Onboarding nevytvára samostatnú konfiguráciu AI.",
    type: "Typ klienta",
    company: "Právnická osoba",
    jurisdictionSk: "Slovensko",
    jurisdictionCz: "Česko",
    person: "Fyzická osoba",
    mode: "Ako pripojiť priečinok",
    convert: "Pridať pomocné súbory do priečinka",
    map: "Mapovať bez zápisu",
    trial_clone: "Vyskúšať na kópii (odporúčané)",
    memory: "Relatívna cesta k existujúcej pamäti",
    anchor: "Text identity nájdený v tomto súbore",
    area: "Oblasť",
    subject: "Subjekt (voliteľné)",
    withoutSubject: "Bez subjektu",
    existingSubject: "Existujúci subjekt",
    newSubject: "Vytvoriť subjekt",
    kind: "Druh prípadu",
    contentious: "Spor (konanie)",
    non_contentious: "Nesporová agenda",
    mapHelp:
      "Mapovanie je iba na čítanie. Oba údaje sú povinné a musia odkazovať na existujúcu pamäť klienta.",
    trial: "Ide o kópiu priečinka klienta. Pred vytvorením práce ju potvrďte.",
    trialConfirm:
      "Rozumiem, že kópia nie je pôvodný priečinok klienta.",
    changes: "Plánované zmeny",
    done: "Prax je pripravená. Klientov a prípady pridáte neskôr z bočného panela alebo Nastavení.",
    error: "Tento krok sa nepodarilo dokončiť.",
  },
  cs: {
    title: "Nastavte svou praxi",
    identity: "Vy a jurisdikce",
    ai: "Data a AI",
    folder: "Složka",
    client: "První klient",
    matter: "První případ",
    back: "Zpět",
    skip: "Nyní přeskočit",
    save: "Uložit a pokračovat",
    preview: "Náhled změn",
    apply: "Potvrdit a provést",
    lawyer: "Vaše jméno",
    jurisdiction: "Jurisdikce",
    language: "Jazyk rozhraní",
    new: "Vytvořit nového",
    existing: "Připojit existujícího",
    parent: "Nadřazená složka",
    name: "Název",
    aiText:
      "Asistent odpovídá přes model, který připojíte v nastavení AI. Onboarding nevytváří samostatnou konfiguraci AI.",
    type: "Typ klienta",
    company: "Právnická osoba",
    jurisdictionSk: "Slovensko",
    jurisdictionCz: "Česko",
    person: "Fyzická osoba",
    mode: "Jak připojit složku",
    convert: "Přidat pomocné soubory do složky",
    map: "Mapovat bez zápisu",
    trial_clone: "Vyzkoušet na kopii (doporučeno)",
    memory: "Relativní cesta k existující paměti",
    anchor: "Text identity nalezený v souboru",
    area: "Oblast",
    subject: "Subjekt (volitelné)",
    withoutSubject: "Bez subjektu",
    existingSubject: "Existující subjekt",
    newSubject: "Vytvořit subjekt",
    kind: "Druh případu",
    contentious: "Spor (řízení)",
    non_contentious: "Nesporná agenda",
    mapHelp:
      "Mapování je pouze pro čtení. Oba údaje jsou povinné a musí odkazovat na existující paměť klienta.",
    trial: "Jde o kopii složky klienta. Před vytvořením práce ji potvrďte.",
    trialConfirm: "Rozumím, že kopie není původní složka klienta.",
    changes: "Plánované změny",
    done: "Praxe je připravena. Klienty a případy přidáte později z postranního panelu nebo Nastavení.",
    error: "Tento krok se nepodařilo dokončit.",
  },
  de: {
    title: "Richten Sie Ihre Praxis ein",
    identity: "Sie und die Jurisdiktion",
    ai: "Daten und KI",
    folder: "Ordner",
    client: "Erster Mandant",
    matter: "Erste Angelegenheit",
    back: "Zurück",
    skip: "Jetzt überspringen",
    save: "Speichern und weiter",
    preview: "Änderungen prüfen",
    apply: "Bestätigen und ausführen",
    lawyer: "Ihr Name",
    jurisdiction: "Jurisdiktion",
    language: "Sprache der Oberfläche",
    new: "Neu erstellen",
    existing: "Bestehende verbinden",
    parent: "Übergeordneter Ordner",
    name: "Name",
    aiText:
      "Der Assistent antwortet über ein Modell, das Sie in den KI-Einstellungen verbinden. Das Onboarding erstellt keine getrennte KI-Konfiguration.",
    type: "Mandantentyp",
    company: "Unternehmen",
    jurisdictionSk: "Slowakei",
    jurisdictionCz: "Tschechien",
    person: "Person",
    mode: "So verbinden Sie den Ordner",
    convert: "Hilfsdateien zum Ordner hinzufügen",
    map: "Ohne Schreiben abbilden",
    trial_clone: "Auf einer Kopie ausprobieren (empfohlen)",
    memory: "Relativer bestehender Speicherpfad",
    anchor: "In der Datei gefundener Identitätstext",
    area: "Bereich",
    subject: "Subjekt (optional)",
    withoutSubject: "Ohne Subjekt",
    existingSubject: "Bestehendes Subjekt",
    newSubject: "Subjekt erstellen",
    kind: "Art der Angelegenheit",
    contentious: "Akte (streitig)",
    non_contentious: "Angelegenheit (nicht streitig)",
    mapHelp:
      "Die Abbildung bleibt schreibgeschützt. Beide Felder sind erforderlich und müssen auf den vorhandenen Mandantenspeicher verweisen.",
    trial:
      "Dies ist eine Kopie des Mandantenordners. Bestätigen Sie sie vor dem Erstellen von Arbeit.",
    trialConfirm:
      "Ich verstehe, dass die Kopie nicht der ursprüngliche Mandantenordner ist.",
    changes: "Geplante Änderungen",
    done: "Ihre Kanzlei ist bereit. Mandanten und Angelegenheiten können Sie später über die Seitenleiste oder Einstellungen hinzufügen.",
    error: "Dieser Schritt konnte nicht abgeschlossen werden.",
  },
};
const field = (label: string, child: ReactNode) => (
  <label className="grid gap-1.5 text-sm font-medium">
    <span>{label}</span>
    {child}
  </label>
);
const DirectoryPickerContext = createContext<
  (() => Promise<string | null>) | null
>(null);
function PathInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const pick = useContext(DirectoryPickerContext);
  const locale = useLocale();
  const label = {
    en: "Choose folder",
    sk: "Vybrať priečinok",
    cs: "Vybrat složku",
    de: "Ordner wählen",
  }[locale];
  return (
    <span className="flex gap-2">
      <Input value={value} onChange={(event) => onChange(event.target.value)} />
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          void pick?.().then((path) => {
            if (path) onChange(path);
          })
        }
      >
        {label}
      </Button>
    </span>
  );
}
const extraText: Record<Language, Record<string, string>> = {
  sk: {
    addClientTitle: "Pridať klienta",
    addFolderTitle: "Pridať priečinok",
    newClient: "Nový klient",
    newMatter: "Nový prípad",
    matterUnder: "Prípad vznikne pod klientom",
    noClientYet: "Vyberte priečinok klienta, pod ktorým prípad vznikne.",
    otherClient: "Iný klient (priečinok)",
    useClient: "Použiť tohto klienta",
    openClientLoading: "Zisťujem, ktorý klient je otvorený…",
    attachTitle: "Pripojiť existujúci priečinok klienta",
    original: "Pôvodný priečinok klienta",
    modeQuestion: "Čo sa stane s pôvodným priečinkom",
    trial_cloneHelp: "LAWOSS vytvorí kópiu priečinka a pracuje len v nej. Originál ostane nedotknutý: nič sa v ňom nezmení, nepribudne ani nezmaže. Vhodné na vyskúšanie.",
    convertHelp: "LAWOSS zapíše priamo do pôvodného priečinka: doplní chýbajúce súbory LAWOSS (kartu klienta, pokyny pre asistenta, pamäť). Vaše súbory neprepíše, nepresunie ani nezmaže.",
    convertConfirm: "Rozumiem, že LAWOSS zapíše do pôvodného priečinka.",
    cloneParent: "Kam uložiť kópiu",
    cloneTarget: "Kópia vznikne ako",
    trialPreview: "Vznikne kópia. Pôvodný priečinok ostane bez zmeny.",
    documentLanguage: "Jazyk dokumentov",
    soleTrader: "Fyzická osoba podnikateľ",
    other: "Iný",
    open: "Otvoriť LAWOSS",
    subjectPlan: "Náhľad subjektu",
    confirmClient: "Potvrdzujem, že vybraný priečinok patrí jednému klientovi.",
    recoverFinish: "Dokončiť prerušený zápis",
    recoverRollback: "Vrátiť prerušený zápis",
    finish: "Dokončiť",
  },
  cs: {
    addClientTitle: "Přidat klienta",
    addFolderTitle: "Přidat složku",
    newClient: "Nový klient",
    newMatter: "Nový případ",
    matterUnder: "Případ vznikne pod klientem",
    noClientYet: "Vyberte složku klienta, pod kterým případ vznikne.",
    otherClient: "Jiný klient (složka)",
    useClient: "Použít tohoto klienta",
    openClientLoading: "Zjišťuji, který klient je otevřený…",
    attachTitle: "Připojit existující složku klienta",
    original: "Původní složka klienta",
    modeQuestion: "Co se stane s původní složkou",
    trial_cloneHelp: "LAWOSS vytvoří kopii složky a pracuje jen v ní. Originál zůstane nedotčený: nic se v něm nezmění, nepřibude ani nesmaže. Vhodné na vyzkoušení.",
    convertHelp: "LAWOSS zapíše přímo do původní složky: doplní chybějící soubory LAWOSS (kartu klienta, pokyny pro asistenta, paměť). Vaše soubory nepřepíše, nepřesune ani nesmaže.",
    convertConfirm: "Rozumím, že LAWOSS zapíše do původní složky.",
    cloneParent: "Kam uložit kopii",
    cloneTarget: "Kopie vznikne jako",
    trialPreview: "Vznikne kopie. Původní složka zůstane beze změny.",
    documentLanguage: "Jazyk dokumentů",
    soleTrader: "Fyzická osoba podnikatel",
    other: "Jiný",
    open: "Otevřít LAWOSS",
    subjectPlan: "Náhled subjektu",
    confirmClient: "Potvrzuji, že vybraná složka patří jednomu klientovi.",
    recoverFinish: "Dokončit přerušený zápis",
    recoverRollback: "Vrátit přerušený zápis",
    finish: "Dokončit",
  },
  en: {
    addClientTitle: "Add a client",
    addFolderTitle: "Add a folder",
    newClient: "New client",
    newMatter: "New matter",
    matterUnder: "The matter will be created under client",
    noClientYet: "Choose the client folder the matter belongs to.",
    otherClient: "Another client (folder)",
    useClient: "Use this client",
    openClientLoading: "Finding the open client…",
    attachTitle: "Connect an existing client folder",
    original: "Original client folder",
    modeQuestion: "What happens to the original folder",
    trial_cloneHelp: "LAWOSS makes a copy of the folder and works only in the copy. The original stays untouched: nothing in it is changed, added or deleted. Good for trying things out.",
    convertHelp: "LAWOSS writes directly into the original folder: it adds the missing LAWOSS files (client card, instructions for the assistant, memory). Your files are not overwritten, moved or deleted.",
    convertConfirm: "I understand that LAWOSS writes into the original folder.",
    cloneParent: "Where to save the copy",
    cloneTarget: "The copy will be created as",
    trialPreview: "A copy will be created. The original folder stays unchanged.",
    documentLanguage: "Document language",
    soleTrader: "Sole trader",
    other: "Other",
    open: "Open LAWOSS",
    subjectPlan: "Preview subject",
    confirmClient: "I confirm this folder belongs to one client.",
    recoverFinish: "Finish interrupted changes",
    recoverRollback: "Roll back interrupted changes",
    finish: "Finish",
  },
  de: {
    addClientTitle: "Mandanten hinzufügen",
    addFolderTitle: "Ordner hinzufügen",
    newClient: "Neuer Mandant",
    newMatter: "Neue Angelegenheit",
    matterUnder: "Die Angelegenheit wird angelegt für den Mandanten",
    noClientYet: "Wählen Sie den Mandantenordner, zu dem die Angelegenheit gehört.",
    otherClient: "Anderer Mandant (Ordner)",
    useClient: "Diesen Mandanten verwenden",
    openClientLoading: "Geöffneter Mandant wird ermittelt…",
    attachTitle: "Bestehenden Mandantenordner verbinden",
    original: "Ursprünglicher Mandantenordner",
    modeQuestion: "Was mit dem Originalordner geschieht",
    trial_cloneHelp: "LAWOSS erstellt eine Kopie des Ordners und arbeitet nur in der Kopie. Das Original bleibt unberührt: darin wird nichts geändert, hinzugefügt oder gelöscht. Geeignet zum Ausprobieren.",
    convertHelp: "LAWOSS schreibt direkt in den Originalordner: Es ergänzt fehlende LAWOSS-Dateien (Mandantenkarte, Hinweise für den Assistenten, Gedächtnis). Ihre Dateien werden nicht überschrieben, verschoben oder gelöscht.",
    convertConfirm: "Ich verstehe, dass LAWOSS in den Originalordner schreibt.",
    cloneParent: "Speicherort der Kopie",
    cloneTarget: "Die Kopie entsteht als",
    trialPreview: "Es entsteht eine Kopie. Der Originalordner bleibt unverändert.",
    documentLanguage: "Dokumentsprache",
    soleTrader: "Einzelunternehmer",
    other: "Andere",
    open: "LAWOSS öffnen",
    subjectPlan: "Subjekt prüfen",
    confirmClient:
      "Ich bestätige, dass dieser Ordner zu einem Mandanten gehört.",
    recoverFinish: "Unterbrochene Änderungen abschließen",
    recoverRollback: "Unterbrochene Änderungen zurücknehmen",
    finish: "Abschließen",
  },
};
/** Kľúče textov onboardingu (pre test terminológie). */
export const welcomeTextKeys = (locale: Language): string[] => [...new Set([...Object.keys(text[locale]), ...Object.keys(extraText[locale])])];

/** Predvolená oblasť nového prípadu; advokát ju môže prepísať. */
export const DEFAULT_MATTER_AREA: Record<Language, string> = { en: "General", sk: "Všeobecné", cs: "Obecné", de: "Allgemein" };
/** Texty krokov onboardingu v jazyku rozhrania. */
export const welcomeText = (locale: Language) => (key: string): string =>
  key === "cancel"
    ? { en: "Cancel", sk: "Zrušiť", cs: "Zrušit", de: "Abbrechen" }[locale]
    : (extraText[locale][key] ?? text[locale][key]);
function DocumentLanguageSelect({
  value,
  onChange,
}: {
  value: DocumentLanguage;
  onChange: (value: DocumentLanguage) => void;
}) {
  return (
    <select
      className="lw-onb-select"
      value={value}
      onChange={(event) => onChange(event.target.value as DocumentLanguage)}
    >
      <option value="sk">SK</option>
      <option value="cs">CS</option>
      <option value="en">EN</option>
    </select>
  );
}
/** Server client in the app; tests pass only the onboarding API. */
// Krok „Ako agent pracuje“ (C1) číta a mení YOLO a pravidlá zmien existujúcimi metódami klienta servera.
export type WelcomeApi = OnboardingApi & Partial<OpenClientReader & Pick<LegalworkServerClient, "listWorkspaces" | "lawossMarketplace" | "lawossTriage" | "lawossYolo" | "setLawossYolo" | "getConfig" | "patchConfig" | "reloadEngine" | "canApprove" | "reconnectWorkspace" | "lawossMovedFolder">>;
const sameFolder = (a: string | undefined, b: string | undefined) =>
  (a ?? "").replaceAll("\\", "/").replace(/\/+$/, "") === (b ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
/**
 * Nová vec patrí pod klienta práve otvoreného pracovného priestoru (alebo klienta veci, ktorá je otvorená),
 * inak pod posledného uloženého. Prepnutie ide cez ten istý zápis profilu ako tlačidlo „Použiť tohto
 * klienta“, takže server overí, že ide o úplného klienta; pri chybe ostane uložený klient.
 */
export async function preferOpenClient(
  api: WelcomeApi,
  profile: OnboardingProfile | null,
  activeId: string | null,
): Promise<OnboardingProfile | null> {
  if (profile?.okf?.enabled !== true || !api.listWorkspaces || !api.listWorkspaceDirectory || !api.readWorkspaceFile) return null;
  const reader: OpenClientReader = { listWorkspaceDirectory: api.listWorkspaceDirectory, readWorkspaceFile: api.readWorkspaceFile };
  try {
    const list = await api.listWorkspaces();
    const open = await resolveOpenClient(reader, list.items, activeId ?? list.activeId);
    if (!open || sameFolder(open.root, profile?.clientRoot)) return null;
    return await api.updateOnboardingProfile({ clientRoot: open.root, step: "matter" });
  } catch {
    return null;
  }
}
/**
 * „+ Nová vec“ pre klienta vybraného v prehľade praxe: zapíše ho ako klienta formulára.
 * Server overí, že priečinok je klient; chybu ohlási volajúci.
 */
export async function chooseClient(api: Pick<WelcomeApi, "updateOnboardingProfile" | "listWorkspaces">, profile: OnboardingProfile | null, clientRoot: string): Promise<OnboardingProfile | null> {
  if (!api.listWorkspaces) throw new Error("client_workspace_unavailable");
  const list = await api.listWorkspaces();
  const root = normalizeDirectoryPath(clientRoot);
  const practice = normalizeDirectoryPath(profile?.officeRoot);
  if (!list.items.some(workspace => !isRetiredRemoteWorkspace(workspace) && sameFolder(workspace.path,clientRoot)) || (practice && root !== practice && !root.startsWith(`${practice}/`))) throw new Error("client_workspace_unavailable");
  if (sameFolder(clientRoot, profile?.clientRoot)) return null;
  return api.updateOnboardingProfile({ clientRoot, step: "matter" });
}
/** Profil bez vybraného klienta: formulár prípadu sa po odmietnutom klientovi pýta znova (nič sa nepreberie potichu). */
function withoutClient(profile: OnboardingProfile | null): OnboardingProfile | null {
  if (!profile?.clientRoot) return profile;
  const { clientRoot: _refused, ...rest } = profile;
  return rest;
}
/** Meno klienta pre formulár veci; bez prístupu k pracovným priestorom názov priečinka. */
async function clientTitleFor(api: WelcomeApi, root: string): Promise<string> {
  const fallback = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? root;
  if (!api.listWorkspaces || !api.listWorkspaceDirectory || !api.readWorkspaceFile) return fallback;
  const reader: OpenClientReader = { listWorkspaceDirectory: api.listWorkspaceDirectory, readWorkspaceFile: api.readWorkspaceFile };
  return api.listWorkspaces().then((list) => clientTitleOf(reader, list.items, root)).catch(() => fallback);
}
/** Klient servera po registrácii pripojeného priečinka (môže mať nový token či port). */
export type RegisteredApi = TriageClient & Pick<OnboardingApi, "updateOnboardingProfile"> & AgentModeApi;
/** Completion details that are not an onboarding apply result. */
export type OnboardingCompletion = {
  workingFolder?: string;
  /** Všetci klienti dávky praxe s pracovným priečinkom (aj prvý); volajúci každého zaregistruje. */
  clients?: OnboardingApplyResult[];
  /** Kam appka po dokončení prejde; bez neho domov vybraného priečinka. */
  landing?: string;
};
type Props = {
  api: WelcomeApi;
  initialStep?: OnboardingStep;
  onComplete: (
    result?: OnboardingApplyResult,
    completion?: OnboardingCompletion,
  ) => void | Promise<void>;
  onOpenAiSettings: () => void;
  pickDirectory: () => Promise<string | null>;
  /** Krok klienta otvorený z tlačidla „Pripojiť existujúci priečinok klienta“. */
  attachExisting?: boolean;
  /** Priečinok z odkazu (`?root=`): krok Priečinok otvorí rovno obrazovku „Toto som našiel“. */
  initialRoot?: string;
  /** Onboarding je už dokončený (`local.prefs`); tok z bočného panela potom nie je hlavná cesta. */
  hasCompletedOnboarding?: boolean;
  /** „Zrušiť“ v toku z bočného panela: návrat tam, odkiaľ advokát prišiel. */
  onCancel?: () => void;
  /**
   * Registrácia a výber pripojeného priečinka ešte pred usporiadaním (welcome-route); bez nej sa len pokračuje.
   * Vráti klienta servera po aktivácii: usporiadanie aj značka dokončenia potom idú cez neho (review 6d).
   */
  onRegister?: (result?: OnboardingApplyResult, completion?: OnboardingCompletion) => Promise<RegisteredApi | undefined>;
  /**
   * Chat s klientom po pridaní priečinka (MČ 19. 10. 2026, welcome-route); jazyk skillov je jazyk profilu.
   * Bez neho „Toto som našiel“ chat neponúka.
   */
  onOpenClientChat?: (request: ClientChatRequest, skillLanguage: Language) => Promise<ClientChatOutcome>;
};
export function LawossWelcomePage({
  api,
  initialStep,
  attachExisting = false,
  initialRoot,
  hasCompletedOnboarding = false,
  onCancel,
  onComplete,
  onRegister,
  onOpenClientChat,
  onOpenAiSettings,
  pickDirectory,
}: Props) {
  const locale = useLocale();
  const tr = welcomeText(locale);
  const wiz = wizardText(locale);
  // Tok z bočného panela (Pridať priečinok, Usporiadať podľa OKF, nový klient či vec) po dokončenom
  // onboardingu nie je hlavná cesta: bez hlavičky krokov a bez Späť (viedlo by na krok Kancelária), so Zrušiť.
  const sidebarFlow = hasCompletedOnboarding && (initialStep !== undefined || initialRoot !== undefined);
  // Živý test 30. 11. 2026: počas sprievodcu ostával titulok okna z predošlej stránky („Dnes“); stránka ho nenastavovala.
  useEffect(() => {
    if (sidebarFlow || typeof document === "undefined") return;
    return scopeWindowTitle(document, t("lawoss.shell.setup", locale));
  }, [sidebarFlow, locale]);
  const [profile, setProfile] = useState<OnboardingProfile | null>(null);
  // Staré kroky (voľba OKF, kancelária, balíky) vedú na Priečinok už pri prvom vykreslení, nie až po načítaní profilu.
  // Priečinok z odkazu (`?root=`) v hlavnej ceste otvorí rovno krok „Toto sme našli“.
  const [step, setStep] = useState<OnboardingStep>(() => {
    const first = visibleOnboardingStep(initialStep ?? "identity");
    return initialRoot && !sidebarFlow && first === "folder" ? "found" : first;
  });
  const [preview, setPreview] = useState<{
    request: Pick<OnboardingPlanRequest, "action">;
    value: OnboardingPreview;
  } | null>(null);
  const [completedResult, setCompletedResult] = useState<
    OnboardingApplyResult | undefined
  >();
  const [busy, setBusy] = useState(false);
  // Chyba môže mať ďalší krok (N-A3-1): pri klientovi vnútri iného klienta tlačidlo otvorí toho klienta.
  // N-A7-1: pri možno presunutom klientovi otázka „Je to ten istý klient?“ s voľbami Prepojiť / Pridať ako nového.
  const [errorState, setErrorState] = useState<{ text: string; action?: { workspaceId: string; label: string }; moved?: { choice: MovedClientChoice; addNew: () => void } } | null>(null);
  const error = errorState?.text ?? null;
  const errorAction = errorState?.action;
  const errorMoved = errorState?.moved;
  const movedServer = api.reconnectWorkspace && api.lawossMovedFolder ? { reconnectWorkspace: api.reconnectWorkspace, lawossMovedFolder: api.lawossMovedFolder } : undefined;
  const linkMoved = movedServer ? (choice: MovedClientChoice) => linkMovedClient(movedServer, choice) : undefined;
  const setError = useCallback((text: string | null) => setErrorState(text === null ? null : { text }), []);
  const failWith = useCallback(
    (reason: unknown) => setErrorState({ text: onboardingErrorMessage(reason, locale), action: onboardingRefusalAction(reason, locale) }),
    [locale],
  );
  const navigate = useNavigate();
  // Chyba pri voľbe priečinka klienta pre nový prípad: zbalená voľba iného klienta sa otvorí (veta chyby odkazuje na ňu).
  const [clientFolderError, setClientFolderError] = useState(false);
  // Vybraný priečinok kroku Priečinok; kým je prázdny, krok ponúka pripojiť existujúci alebo začať nanovo.
  const [foundRoot, setFoundRoot] = useState<string | null>(initialRoot ?? null);
  // Voľby „Toto sme našli“ a to, čo krok pripojil (C1): z úložiska prehliadača, prežijú Späť aj obnovenie.
  const [savedChoice, setSavedChoice] = useState<FoundChoice | undefined>(undefined);
  const [connected, setConnected] = useState<WizardConnected | undefined>(undefined);
  const found = foundText(locale);
  // „+ Nová vec“ mimo prvého onboardingu: formulár počká, kým sa zistí otvorený klient.
  const [openClientPending, setOpenClientPending] = useState(initialStep === "matter");
  const [clientTitle, setClientTitle] = useState("");
  // Obrazovka „Toto som našiel“ dostane stabilného klienta roztriedenia; jej návrh sa inak volá pri každom vykreslení znova.
  const triage = useMemo<TriageClient | null>(
    () => (api.lawossTriage ? { lawossTriage: api.lawossTriage } : null),
    [api],
  );
  const reportError = failWith;
  const clearError = useCallback(() => setError(null), []);
  // Sprievodca je otvorený: odkaz späť v Nastaveniach AI už netreba.
  useEffect(() => { clearOnboardingReturn(); }, []);
  const storage = () => (typeof window === "undefined" ? null : window.localStorage);
  useEffect(() => {
    let cancelled = false;
    setOpenClientPending(initialStep === "matter");
    void api
      .onboardingStatus()
      .then(async (status) => {
        if (cancelled) return;
        setProfile(status.profile);
        if (initialStep === "matter") {
          // Klient vybraný v prehľade praxe (`?root=`, prehľad praxe) má prednosť pred otvoreným klientom.
          // Ak ho nastaviť nejde, formulár to povie; nová vec nesmie potichu vzniknúť u iného klienta.
          const preferred = initialRoot
            ? await chooseClient(api, status.profile, initialRoot).catch((reason: unknown) => {
              // #168: odmietnutý klient (neregistrovaný, mimo praxe, chýbajúci) sa nenahradí uloženým klientom profilu.
              // Formulár ostane bez vybraného klienta s otvorenou voľbou klienta a vetou chyby (oprava onboardingu 19. 10.).
              setProfile(withoutClient(status.profile));
              failWith(reason);
              setClientFolderError(true);
              return null;
            })
            : await preferOpenClient(api, status.profile, readActiveWorkspaceId());
          if (cancelled) return;
          if (preferred) setProfile(preferred);
          setOpenClientPending(false);
        }
        if (typeof window !== "undefined")
          setPreview(readPendingOnboarding(window.localStorage));
        const saved =
          typeof window === "undefined"
            ? DEFAULT_ONBOARDING_PROGRESS
            : readOnboardingProgress(window.localStorage);
        // Krok, priečinok, voľby a pripojenie po prerušení (wizard-flow.ts); voľby z úložiska len k tomuto profilu.
        const resume = wizardResume({ initialStep, initialRoot, profile: status.profile, saved, foundRootMissing: status.foundRootMissing, hasCompletedOnboarding, sidebarFlow });
        setStep(resume.step);
        // Aj pri zmene `?root=` na už zobrazenej stránke (#478): počiatočný stav sa nastavil len pri prvom vykreslení.
        setFoundRoot(resume.foundRoot ?? null);
        setSavedChoice(resume.found);
        setConnected(resume.connected);
        // Zmiznutý priečinok (aj v krokoch 4–6): krok Dokumenty s krátkou vetou (zmaže ju ďalšia akcia);
        // uložený priečinok aj pripojenie k nemu sa zabudnú.
        if (resume.missing) {
          setError(foundText(locale)("resumeFolderMissing", { name: folderName(resume.missing) }));
          if (!sidebarFlow) patchOnboardingProgress(storage(), { step: "folder", found: undefined, connected: undefined });
        }
        if (resume.profilePatch) void api.updateOnboardingProfile(resume.profilePatch).then(setProfile, (reason: unknown) => console.warn("[lawoss] onboarding resume folder", reason));
      })
      .catch(() => {
        if (cancelled) return;
        setOpenClientPending(false);
        setError(tr("error"));
      });
    return () => { cancelled = true; };
  }, [api, initialStep, initialRoot, hasCompletedOnboarding]);
  /** Každé dokončenie zapíše do profilu značku `completedAt` (#96), až potom pokračuje volajúci. */
  // Klient po registrácii pred usporiadaním; server mohol po aktivácii zmeniť token či port.
  const registeredApi = useRef<RegisteredApi | undefined>(undefined);
  const finish = async (current: OnboardingProfile | null, result?: OnboardingApplyResult, completion?: OnboardingCompletion) => {
    const marked = await markOnboardingCompleted(registeredApi.current ?? api, current);
    if (marked) setProfile(marked);
    // Po dokončení nie je čo obnovovať: voľby a pripojenie sprievodcu sa zabudnú.
    if (!sidebarFlow) patchOnboardingProgress(storage(), { found: undefined, connected: undefined });
    await onComplete(result, completion);
  };
  const [registeredClient, setRegisteredClient] = useState<RegisteredApi | undefined>(undefined);
  const register = async (result?: OnboardingApplyResult, completion?: OnboardingCompletion) => {
    const registered = await onRegister?.(result, completion);
    if (registered) { registeredApi.current = registered; setRegisteredClient(registered); }
    return registered;
  };
  // Krok práve zapisuje (dávka v kroku 3, chat či usporiadanie v kroku Pripravené): ukazovateľ priebehu a Späť sú vypnuté.
  const [stepBusy, setStepBusy] = useState(false);
  const navBusy = busy || stepBusy;
  const stepNow = useRef(step);
  stepNow.current = step;
  const savedClientRoot = profile?.clientRoot;
  useEffect(() => {
    let cancelled = false;
    setClientTitle("");
    if (savedClientRoot) void clientTitleFor(api, savedClientRoot).then((title) => { if (!cancelled) setClientTitle(title); });
    return () => { cancelled = true; };
  }, [api, savedClientRoot]);
  /**
   * R3: OKF je vždy zapnuté; prvá odpoveď, ktorá zapisuje súbory OKF, je vzatie oznámenia na vedomie.
   * Zapíše sa len raz za verziu oznámenia, inak by každá odpoveď prepísala `acknowledgedAt`.
   */
  const acknowledgeOkf = async (patch: Pick<Partial<OnboardingProfile>, "step"> = {}) => {
    if (!needsOkfAcknowledgement(profile)) return;
    setProfile(await (registeredApi.current ?? api).updateOnboardingProfile({ okf: okfChoice(true, new Date()), ...patch }));
  };
  // Formulár klienta (`?continue=client`) zapisuje súbory OKF do priečinka klienta.
  const writesClientOkf = preview?.request.action === "client" || preview?.request.action === "existing";
  const flow = createWizardFlow({
    // Po skorej registrácii (krok 3) môže mať server nový token či port: kroky 4–6 ukladajú cez neho.
    live: () => registeredApi.current ?? api,
    storage,
    currentStep: () => stepNow.current,
    register: (result, completion) => register(result, completion),
    onStep: (next, saved) => { setProfile(saved); setStep(next); },
  });
  const move = async (
    next: OnboardingStep,
    patch: Parameters<typeof flow.move>[1] = {},
  ) => {
    setBusy(true);
    setError(null);
    try {
      const saved = await flow.move(next, patch);
      if (next === "done") await finish(saved, completedResult);
    } catch (reason) {
      failWith(reason);
    } finally {
      setBusy(false);
    }
  };
  // Náhľad zmien sa po vytvorení posunie do zorného poľa, aby jeho potvrdenie nebolo pod okrajom okna.
  const previewSection = useRef<HTMLElement | null>(null);
  // N-A5-5: odmietnutie (napr. vnorený klient) je navrchu stránky; posunie sa do zorného poľa a dostane fokus.
  const errorBanner = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (errorState) revealError(errorBanner.current, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  }, [errorState]);
  // Nový krok začína hore; inak by po dlhom náhľade ostal posunutý a jeho nadpis by nebolo vidieť.
  const scrollArea = useRef<HTMLDivElement | null>(null);
  // Po prechode na iný krok sa fokus presunie na jeho obsah (čítačka oznámi nový krok, Tab pokračuje odtiaľ).
  const panel = useRef<HTMLElement | null>(null);
  const firstStep = useRef(true);
  useEffect(() => {
    scrollArea.current?.scrollTo?.({ top: 0 });
    if (firstStep.current) { firstStep.current = false; return; }
    panel.current?.querySelector<HTMLElement>("h2")?.focus?.();
  }, [step]);
  useEffect(() => {
    if (!preview) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    previewSection.current?.scrollIntoView?.({ block: "start", behavior: reduced ? "auto" : "smooth" });
  }, [preview]);
  const plan = async (request: OnboardingPlanRequest) => {
    setBusy(true);
    setError(null);
    try {
      if (request.action === "matter" && initialRoot) await chooseClient(api,profile,request.clientRoot);
      const pending = { request, value: await api.planOnboarding(request) };
      setPreview(pending);
      writePendingOnboarding(window.localStorage, pending);
    } catch (reason) {
      const choice = movedClientChoice(reason);
      if (choice && (request.action === "existing" || request.action === "client")) setErrorState({ text: onboardingErrorMessage(reason, locale), moved: { choice, addNew: () => void plan({ ...request, confirmNewClient: true }) } });
      else failWith(reason);
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      if (writesClientOkf) await acknowledgeOkf();
      const result = await api.applyOnboarding({
        id: preview.value.id,
        fingerprint: preview.value.fingerprint,
        confirm: true,
      });
      const roots = {
        ...(preview.request.action === "office" && result.root
          ? { officeRoot: result.root }
          : {}),
        ...(result.clientRoot ? { clientRoot: result.clientRoot } : {}),
        ...(preview.request.action === "subject" && result.root
          ? { subjectRoot: result.root }
          : {}),
        ...(preview.request.action === "matter"
          ? { subjectRoot: result.subjectRoot ?? null }
          : {}),
        ...(result.matterRoot ? { matterRoot: result.matterRoot } : {}),
        ...(result.trial === true
          ? { trial: true }
          : preview.request.action === "existing"
            ? { trial: false }
            : {}),
      };
      const next =
        preview.request.action === "office"
          ? "done"
          : preview.request.action === "matter"
            ? "done"
            : "matter";
      setCompletedResult(result);
      const updated = await api.updateOnboardingProfile({ ...roots, step: next });
      setProfile(updated);
      setStep(next);
      setPreview(null);
      writePendingOnboarding(window.localStorage, null);
      if (next === "done") await finish(updated, result);
    } catch (reason) {
      failWith(reason);
    } finally {
      setBusy(false);
    }
  };
  const recover = async (action: "finish" | "rollback") => {
    if (!preview || !api.recoverOnboarding) return;
    setBusy(true);
    setError(null);
    try {
      await api.recoverOnboarding({
        id: preview.value.id,
        fingerprint: preview.value.fingerprint,
        confirm: true,
        action,
      });
      if (action === "finish") await apply();
      else {
        setPreview(null);
        writePendingOnboarding(window.localStorage, null);
      }
    } catch (reason) {
      failWith(reason);
    } finally {
      setBusy(false);
    }
  };
  const complete = async (result: OnboardingApplyResult | undefined, completion?: OnboardingCompletion) => {
    setBusy(true);
    setError(null);
    try {
      await finish(profile, result, completion);
    } catch (reason) {
      failWith(reason);
    } finally {
      setBusy(false);
    }
  };
  const steps = visibleOnboardingSteps();
  const idx = steps.indexOf(step);
  // Formuláre klienta a veci z bočného panela nie sú na hlavnej ceste a hlavičku krokov nemajú.
  const mainPath = !sidebarFlow && step !== "client" && step !== "matter";
  // Sprievodca po krokoch (C1) beží na hlavnej ceste s klientom roztriedenia; inak pôvodný tok.
  const wizard = mainPath && triage !== null;
  const base = profile ?? {
    version: 1,
    lawyerName: "",
    jurisdiction: "sk",
    language: locale,
  };
  const identity = { lawyerName: base.lawyerName, jurisdiction: base.jurisdiction, language: base.language };
  // Tok z bočného panela: krok Priečinok a „Toto som našiel“ vykresľujú vlastné obrazovky s navigáciou pri nadpise.
  const folderScreen = !wizard && (step === "folder" || step === "found") && triage !== null;
  /**
   * Vybraný priečinok sa uloží do profilu na obnovu po prerušení (M1); tok z bočného panela po dokončenom
   * onboardingu obnovu nemá. Zlyhaný zápis výber nezastaví, obnova len nebude vedieť priečinok.
   * Sprievodca ho posiela spolu s krokom (`foundRootPatch`), aby staršia odpoveď neprepísala novší profil.
   */
  const foundRootPatch = (root: string | null) => (sidebarFlow || !profile ? {} : { foundRoot: root });
  const rememberFoundRoot = (root: string | null) => {
    if (sidebarFlow || !profile) return;
    void flow.rememberFoundRoot(root)
      .then(setProfile, (reason: unknown) => console.warn("[lawoss] onboarding resume folder", reason));
  };
  /** Nový priečinok: staré voľby a pripojenie patria inému priečinku a zabudnú sa. */
  const forgetConnection = () => {
    setSavedChoice(undefined);
    setConnected(undefined);
    patchOnboardingProgress(storage(), { found: undefined, connected: undefined });
  };
  const chooseFoundRoot = (root: string) => {
    setError(null);
    if (root !== foundRoot || connected?.kind === "fresh") forgetConnection();
    setFoundRoot(root);
    if (wizard) void move("found", foundRootPatch(root));
    else rememberFoundRoot(root);
  };
  const changeFolder = () => {
    setError(null);
    setFoundRoot(null);
    forgetConnection();
    if (wizard) void move("folder", foundRootPatch(null));
    else rememberFoundRoot(null);
  };
  /**
   * Krok „Toto sme našli“ pripojil priečinok: zapamätá sa (návrat, obnova, súhrn), priečinok sa zaregistruje,
   * aby krok AI a schvaľovania videl pracovný priečinok, a sprievodca pokračuje krokom AI asistent.
   * Zlyhaná registrácia nezastaví sprievodcu; dokončenie ju zopakuje a chybu vtedy ohlási.
   */
  const onConnected = async (next: WizardConnected, result?: OnboardingApplyResult, completion?: OnboardingCompletion) => {
    setConnected(next);
    // Pokračuje len z kroku, ktorý zápis spustil (poistka popri vypnutom ukazovateli priebehu).
    setBusy(true);
    try { await flow.connected(next, result, completion); }
    catch (reason) { failWith(reason); }
    finally { setBusy(false); }
  };
  // Firemné pravidlá oprávnení ako v Nastaveniach; stabilná hodnota, aby sa stav nenačítaval pri každom vykreslení.
  const firmEntry = useOrgPolicy("tools.permissions");
  const firmKey = JSON.stringify(firmEntry ?? null);
  const firm = useMemo<FirmPermissions>(() => (firmEntry ? { mode: firmEntry.mode, locked: firmEntry.locked, value: firmEntry.value } : null), [firmKey]);
  const agentApi = useMemo<AgentModeApi>(() => registeredClient ?? api, [registeredClient, api]);
  const agent = useAgentMode(agentApi, wizard && (step === "ai" || step === "ready"), firm, {
    releaseFirm: (change) => changeOrgPolicySetting("tools.permissions", change),
  });
  const [revealAgentMode, setRevealAgentMode] = useState(false);
  const backTo = (target: OnboardingStep) => (
    <button type="button" className="lw-btn" disabled={navBusy} onClick={() => void move(target)}>
      {wiz("back")}
    </button>
  );
  const backNav = sidebarFlow ? (
    <button type="button" className="lw-btn" disabled={busy} onClick={onCancel}>
      {tr("cancel")}
    </button>
  ) : (
    <Button
      variant="ghost"
      onClick={() => void move(steps[Math.max(0, idx - 1)] ?? "identity")}
    >
      {tr("back")}
    </Button>
  );
  const wizardFolder = (
    <FolderStep
      api={api}
      identity={identity}
      text={found}
      nav={backTo("identity")}
      pickDirectory={pickDirectory}
      wizard={{ text: wiz, resume: foundRoot ? { name: folderName(foundRoot), onContinue: () => void move("found") } : undefined }}
      onFound={chooseFoundRoot}
      onAcknowledge={() => acknowledgeOkf()}
      // R7: „Začať nanovo“ nezaregistruje koreň kancelárie ako pracovný priečinok (rozhodnutie 19. 10. 2026);
      // sprievodca ukáže novú kanceláriu v kroku „Toto sme našli“ a na konci ponúkne pridať prvého klienta.
      onFreshDone={async (result) => {
        const root = result.root ?? profile?.officeRoot;
        if (!root) { await complete(result, FRESH_OFFICE_COMPLETION); return; }
        // Nová kancelária: predtým vybraný priečinok sa zabudne aj na serveri (krok Dokumenty ho už neponúkne).
        setFoundRoot(null);
        setSavedChoice(undefined);
        const next: WizardConnected = { kind: "fresh", root, result };
        setConnected(next);
        patchOnboardingProgress(storage(), { found: undefined, connected: next });
        await move("found", foundRootPatch(null));
      }}
      onError={reportError}
      onClearError={clearError}
    />
  );
  const wizardFound = connected && (connected.kind === "fresh" || connected.root === foundRoot) ? (
    <WizardConnectedView
      text={wiz}
      busy={busy}
      title={wiz("foundTitle")}
      lead={connected.kind === "fresh" ? wiz("foundFreshLead") : wiz("foundConnectedLead")}
      tree={<ConnectedTree text={wiz} connected={connected} />}
      nav={<>{backTo("folder")}{connected.kind === "fresh" ? null : <button type="button" className="lw-btn" disabled={busy} onClick={changeFolder}>{found("changeFolder")}</button>}</>}
      onContinue={() => void move("ai")}
    />
  ) : foundRoot && triage ? (
    <FoundScreen
      api={api}
      onLinkMoved={linkMoved}
      triage={triage}
      identity={identity}
      text={found}
      root={foundRoot}
      onAcknowledge={() => acknowledgeOkf({ step: "found" })}
      onDone={async (result, completion) => {
        setCompletedResult(result);
        await finish(profile, result, completion);
      }}
      onRegister={register}
      onChangeFolder={changeFolder}
      onPickRoot={chooseFoundRoot}
      onError={reportError}
      onClearError={clearError}
      wizard={{
        text: wiz,
        initial: savedChoice,
        back: backTo("folder"),
        onChoice: (choice) => { setSavedChoice(choice); patchOnboardingProgress(storage(), { found: choice }); },
        onConnected,
        onBusy: setStepBusy,
      }}
    />
  ) : wizardFolder;
  return (
    <DirectoryPickerContext.Provider value={pickDirectory}>
      {/* Koreň appky má overflow: hidden; bez vlastnej posúvateľnej oblasti by náhľad zmien a jeho
          potvrdenie v nižšom okne neboli dosiahnuteľné (D1 na zabalenej appke). */}
      <div ref={scrollArea} className="lw-onb h-screen overflow-y-auto" data-lawoss-onboarding-scroll>
      {/* Okno bez systémovej lišty: bez tohto pásu sa počas onboardingu nedá posunúť (rovnaký pás ako v Page). */}
      <div aria-hidden className="fixed inset-x-0 top-0 z-20 h-10 mac:titlebar-drag" />
      <main
        className="lw-onb-main mx-auto min-h-full max-w-3xl px-4 py-12 sm:px-6"
        data-lawoss-onboarding-step={step}
      >
        <header>
          <p className="lw-onb-brand">
            <img src={lawossMark} alt="" aria-hidden />
            <LawossWordmark className="lw-onb-wordmark" />
            <span className="sr-only">LAWOSS</span>
          </p>
          {/* N-A5-5: v nastavenej praxi je „Pridať klienta“ (aj jeho ďalší krok s prípadom) pridaním klienta a „Nový
              prípad“ pridaním prípadu, nie nastavením praxe. „Pridať priečinok“ a odkaz `?root=` pridávajú priečinok (#272). */}
          <h1 className="lw-onb-title">{tr(!sidebarFlow ? "title" : initialStep === "matter" ? "newMatter" : initialStep === "client" ? "addClientTitle" : "addFolderTitle")}</h1>
          {mainPath && idx >= 0 ? (
            <WizardProgress text={wiz} steps={steps} current={idx} disabled={navBusy} onGo={wizard ? (target) => void move(target) : undefined} />
          ) : null}
        </header>
        {error ? (
          <p
            ref={errorBanner}
            role="alert"
            tabIndex={-1}
            className="lw-status err"
          >
            {error}
            {errorAction ? (
              <Button type="button" variant="outline" size="sm" className="ml-2" onClick={() => navigate(workspaceProjectRoute(errorAction.workspaceId))}>
                {errorAction.label}
              </Button>
            ) : null}
            {errorMoved && linkMoved ? (
              <Button type="button" variant="outline" size="sm" className="ml-2" disabled={busy} onClick={() => void linkMoved(errorMoved.choice).then((workspace) => navigate(workspaceProjectRoute(workspace.id)), failWith)}>
                {movedClientActions(locale).link}
              </Button>
            ) : null}
            {errorMoved ? (
              <Button type="button" variant="outline" size="sm" className="ml-2" disabled={busy} onClick={errorMoved.addNew}>
                {movedClientActions(locale).addNew}
              </Button>
            ) : null}
          </p>
        ) : null}
        <section ref={panel} className="lw-onb-panel grid gap-5">
          {step === "identity" ? (
            <OfficeStep
              base={base}
              locale={locale}
              text={wiz}
              jurisdictionLabels={{ sk: tr("jurisdictionSk"), cz: tr("jurisdictionCz") }}
              busy={busy}
              onSave={async (next) => {
                setBusy(true);
                setError(null);
                try {
                  setLanguagePreference(next.language);
                  setProfile(await api.updateOnboardingProfile(next));
                  await move("folder");
                } catch (reason) {
                  failWith(reason);
                } finally {
                  setBusy(false);
                }
              }}
            />
          ) : null}
          {wizard && step === "folder" ? wizardFolder : null}
          {wizard && step === "found" ? wizardFound : null}
          {step === "ai" ? (
            wizard ? (
              <AssistantStep
                text={wiz}
                locale={locale}
                busy={busy || agent.saving}
                nav={backTo("found")}
                // Nastavenia AI potom ukážu „Späť do nastavenia praxe“ (return-link.tsx).
                onOpenAiSettings={() => { markOnboardingReturn(); onOpenAiSettings(); }}
                onContinue={() => void move("ready")}
                agentMode={
                  <AgentModeSection
                    text={wiz}
                    locale={locale}
                    state={agent.state}
                    canWrite={agent.canWrite}
                    saving={agent.saving}
                    failed={agent.failed}
                    control={agent.control}
                    busy={busy}
                    reveal={revealAgentMode}
                    onYolo={(enabled) => void agent.setYolo(enabled)}
                    onAsk={() => void agent.askBeforeChanges()}
                  />
                }
              />
            ) : (
              <>
                <h2 className="text-xl font-semibold">{tr("ai")}</h2>
                <p className="text-muted-foreground">{tr("aiText")}</p>
                <OnboardingAiPanel
                  locale={locale}
                  busy={busy}
                  onOpenAiSettings={onOpenAiSettings}
                  onContinue={() => void move("folder")}
                />
              </>
            )
          ) : null}
          {wizard && step === "ready" ? (
            <ReadyStepLive
              text={wiz}
              found={found}
              connected={connected}
              agent={agentSummary(agent.state)}
              busy={busy}
              nav={backTo("ai")}
              triage={registeredClient ?? triage}
              onBusy={setStepBusy}
              onRegister={register}
              onOpenChat={onOpenClientChat ? (request) => onOpenClientChat(request, identity.language) : undefined}
              onFinish={async (result, completion) => {
                setCompletedResult(result);
                await finish(profile, result, completion);
              }}
              onGo={(target) => {
                setRevealAgentMode(target === "approvals");
                void move(target === "approvals" ? "ai" : target);
              }}
              onError={reportError}
              onClearError={clearError}
            />
          ) : null}
          {folderScreen && triage ? (
            foundRoot ? (
              <FoundScreen
                api={api}
                onLinkMoved={linkMoved}
                triage={triage}
                identity={identity}
                text={found}
                root={foundRoot}
                onAcknowledge={() => acknowledgeOkf({ step: "found" })}
                onDone={async (result, completion) => {
                  setCompletedResult(result);
                  await finish(profile, result, completion);
                }}
                onRegister={register}
                onChangeFolder={() => { setError(null); setFoundRoot(null); rememberFoundRoot(null); }}
                onPickRoot={(path) => { setError(null); setFoundRoot(path); rememberFoundRoot(path); }}
                onError={reportError}
                onClearError={clearError}
                onOpenChat={onOpenClientChat ? (request) => onOpenClientChat(request, identity.language) : undefined}
              />
            ) : (
              <FolderStep
                api={api}
                identity={identity}
                text={found}
                nav={backNav}
                pickDirectory={pickDirectory}
                onFound={(root) => {
                  setError(null);
                  setFoundRoot(root);
                  rememberFoundRoot(root);
                }}
                onAcknowledge={() => acknowledgeOkf()}
                // R7: „Začať nanovo“ nezaregistruje koreň kancelárie ako pracovný priečinok (rozhodnutie 19. 10. 2026);
                // advokát pristane na Klienti a prípady pri „Pridať klienta“.
                onFreshDone={(result) => complete(result, FRESH_OFFICE_COMPLETION)}
                onError={reportError}
                onClearError={clearError}
              />
            )
          ) : null}
          {step === "client" ? (
            <Client
              base={base}
              locale={locale}
              tr={tr}
              busy={busy}
              onPlan={plan}
              initialExisting={attachExisting && initialStep === "client"}
              addingClient={sidebarFlow}
            />
          ) : null}
          {step === "matter" && openClientPending ? (
            <p role="status">{tr("openClientLoading")}</p>
          ) : null}
          {step === "matter" && !openClientPending ? (
            <Matter
              title={sidebarFlow ? tr("newMatter") : tr("matter")}
              nav={<>{backNav}<Button variant="ghost" disabled={busy} onClick={() => void move("done")}>{tr("skip")}</Button></>}
              chooserOpen={clientFolderError}
              clientTitle={clientTitle}
              base={base}
              locale={locale}
              tr={tr}
              busy={busy}
              onPlan={plan}
              onClientChange={async (clientRoot) => {
                setBusy(true);
                setError(null);
                setClientFolderError(false);
                try {
                  setProfile(
                    await api.updateOnboardingProfile({
                      clientRoot,
                      step: "matter",
                    }),
                  );
                } catch (reason) {
                  failWith(reason);
                  setClientFolderError(true);
                } finally {
                  setBusy(false);
                }
              }}
              onSubjectChange={async (subjectRoot) => {
                setBusy(true);
                setError(null);
                try {
                  setProfile(
                    await api.updateOnboardingProfile({
                      subjectRoot,
                      step: "matter",
                    }),
                  );
                } catch (reason) {
                  failWith(reason);
                } finally {
                  setBusy(false);
                }
              }}
            />
          ) : null}
          {step === "done" ? (
            <>
              <Check className="lw-onb-done size-8" />
              <p>{tr("done")}</p>
              <Button disabled={busy} onClick={() => void complete(completedResult)}>
                {tr("open")}
              </Button>
            </>
          ) : null}
        </section>
        {preview ? (
          <section ref={previewSection} className="lw-onb-panel lw-onb-preview" data-lawoss-onboarding-preview>
            <h2 className="flex gap-2 font-semibold">
              <ShieldCheck className="size-5" />
              {tr("changes")}
            </h2>
            {preview.value.preview.label ? (
              <p className="mt-3 break-all text-sm">
                {preview.value.preview.label}
              </p>
            ) : null}
            {preview.value.preview.officeMemoryRoot ? (
              <p className="mt-3 break-all text-sm">
                {
                  {
                    sk: "Povoliť pamäť kancelárie",
                    cs: "Povolit paměť kanceláře",
                    en: "Allow office memory",
                    de: "Kanzleispeicher erlauben",
                  }[locale]
                }
                : {preview.value.preview.officeMemoryRoot}
              </p>
            ) : null}
            <ul className="mt-3 list-disc pl-5 text-sm">
              {(preview.value.preview.operations ?? []).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {(preview.value.preview.warnings ?? []).map((item) => (
              <p key={item} className="mt-2 text-sm text-[var(--lw-warning)]">
                {item === "trial_clone" ? tr("trialPreview") : item}
              </p>
            ))}
            {writesClientOkf && needsOkfAcknowledgement(profile) ? (
              <div className="mt-3 grid gap-1 text-sm" data-lawoss-okf-notice>
                <OkfNotice text={found} />
                <p className="text-xs text-muted-foreground">{found("acknowledge")}</p>
              </div>
            ) : null}
            <div className="mt-5 flex gap-2">
              <Button disabled={busy} onClick={() => void apply()}>
                {tr("apply")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setPreview(null);
                  writePendingOnboarding(window.localStorage, null);
                }}
              >
                {tr("cancel")}
              </Button>
            </div>
            {error && api.recoverOnboarding ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void recover("finish")}
                >
                  {tr("recoverFinish")}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void recover("rollback")}
                >
                  {tr("recoverRollback")}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
        {/* Sprievodca má navigáciu pri nadpise každého kroku. V toku z bočného panela počas obrazovky „Toto som
            našiel“ päta nie je: bežiaci zápis by sa dal potichu opustiť; obrazovka má vlastné „Vybrať iný
            priečinok“, vypnuté počas zápisu. Krok Priečinok má Späť pri nadpise. */}
        {/* Formulár prípadu má Zrušiť a Teraz preskočiť pri nadpise (test 19. 10. 2026); kým sa hľadá klient, ostáva päta. */}
        {!wizard && step !== "identity" && step !== "done" && !(step === "matter" && !openClientPending) && !foundRoot && !folderScreen ? (
          <footer className="mt-8 flex justify-between">
            {backNav}
            {step === "client" || step === "matter" ? (
              <Button
                variant="ghost"
                onClick={() => void move(step === "client" ? "matter" : "done")}
              >
                {tr("skip")}
              </Button>
            ) : null}
          </footer>
        ) : null}
      </main>
      </div>
    </DirectoryPickerContext.Provider>
  );
}

/** Krok Pripravené so živým stavom modelu v priestore klienta, s ktorým sa otvorí chat (N-A2-4). */
function ReadyStepLive(props: Omit<ReadyStepProps, "model">) {
  const chatWith = readyChatClient(props.connected);
  const model = useOnboardingModel(chatWith ? { workspaceId: chatWith.result.workspace?.id, directory: chatWith.root } : undefined);
  return <ReadyStep {...props} model={model} offer={<MarketplaceOffer busy={props.busy} />} />;
}

/** Rodičovský priečinok cesty (aj vloženej v úvodzovkách); kópia skúšobného klonu vznikne predvolene vedľa originálu. */
export function parentFolderOf(path: string): string {
  const trimmed = unquotedTypedPath(path).replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (cut <= 0) return "";
  const parent = trimmed.slice(0, cut);
  // Windows: `D:` bez lomky je aktuálny priečinok disku, nie jeho koreň (`join` z neho
  // spraví relatívne `D:názov`). Koreň zdieľania dostane lomku ako z `resolve()`
  // (`\\nas\Klienti\`, viď `lawoss/okf/src/canonical-path.ts`); samotný server
  // (`\\nas`) priečinok nie je, kópiu vtedy umiestni advokát.
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  if (/^(?:\\\\|\/\/)[^\\/]+$/.test(parent)) return "";
  if (/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+$/.test(parent)) return `${parent}${trimmed[cut]}`;
  return parent;
}
const folderName = (path: string) => unquotedTypedPath(path).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
/** Názov klienta pripájaného priečinka (karta klienta, pracovný priestor). */
export const existingClientTitle = (root: string) => folderName(root) || "Client";
/** Názov kópie tak, ako ho vytvorí server (`planExistingClient`). */
// Ako server (safeSegment): bez bodiek a medzier na konci, inak by náhľad ukázal iný priečinok, než vznikne.
export const trialCloneName = (original: string, date: string) => `${folderName(original).replace(/[. ]+$/, "") || "client"} (trial ${date})`;
/** Cieľ kópie pod poľom „Kam uložiť kópiu“. */
export const cloneTargetOf = (cloneParent: string, original: string, date: string) =>
  `${unquotedTypedPath(cloneParent).replace(/[\\/]+$/, "")}/${trialCloneName(original, date)}`;
/** Režimy pripojenia v poradí ponuky; skúšobný klon je prvý a predvolený, mapovanie skryje alfa prepínač. */
const EXISTING_MODES = visibleExistingClientModes(["trial_clone", "convert", "map"] as const);
/** Statické kľúče pomocných textov režimov, aby i18n audit nevidel dynamicky skladaný kľúč. */
const EXISTING_MODE_HELP: Record<ExistingClientMode, string> = {
  trial_clone: "trial_cloneHelp",
  convert: "convertHelp",
  map: "mapHelp",
};
/**
 * Platnosť formulára klienta. Režim, pamäť, kotva, kam uložiť kópiu a potvrdenia patria len k pripojeniu
 * existujúceho priečinka; nový klient potrebuje iba názov a nadradený priečinok. (Predvolený režim je
 * `trial_clone` a jeho „kam uložiť kópiu“ sa pri novom klientovi odvodí z názvu ako prázdne, takže
 * „Náhľad zmien“ ostával vypnutý.)
 */
export function clientFormValid(form: {
  existing: boolean;
  value: string;
  clientParent: string;
  mode: ExistingClientMode;
  memoryPath: string;
  identityAnchor: string;
  cloneParent: string;
  confirmedWrite: boolean;
  confirmedClient: boolean;
}): boolean {
  if (!form.value.trim()) return false;
  if (!form.existing) return Boolean(form.clientParent.trim());
  if (form.mode === "map") return Boolean(form.memoryPath.trim() && form.identityAnchor.trim());
  if (form.mode === "trial_clone" && !form.cloneParent.trim()) return false;
  if (form.mode === "convert" && !form.confirmedWrite) return false;
  return form.confirmedClient;
}
export function Client({
  base,
  locale,
  tr,
  busy,
  onPlan,
  initialExisting = false,
  addingClient = false,
}: {
  base: OnboardingProfile;
  locale: Language;
  tr: (key: string) => string;
  busy: boolean;
  onPlan: (r: OnboardingPlanRequest) => Promise<void>;
  initialExisting?: boolean;
  /** Prax je nastavená (bočný panel „Pridať klienta“): nadpis „Nový klient“, nie „Prvý klient“ (N-A5-5). */
  addingClient?: boolean;
}) {
  const [existing, setExisting] = useState(initialExisting);
  const [value, setValue] = useState("");
  // Kým ho advokát nezmení, je to priečinok Klienti kancelárie; profil sa v toku z bočného panela
  // načíta až po prvom vykreslení, preto odvodená hodnota, nie počiatočný stav.
  const [clientParentChoice, setClientParent] = useState<string | null>(null);
  const clientParent = clientParentChoice ?? clientsFolderOf(base.officeRoot);
  const [docLanguage, setDocLanguage] = useState<DocumentLanguage>(
    documentLanguage(locale),
  );
  const [confirmedClient, setConfirmedClient] = useState(false);
  const [confirmedWrite, setConfirmedWrite] = useState(false);
  const [type, setType] = useState<ClientType>("po");
  const [mode, setMode] = useState<ExistingClientMode>(EXISTING_MODES[0] ?? "trial_clone");
  const [memoryPath, setMemoryPath] = useState("");
  const [identityAnchor, setIdentityAnchor] = useState("");
  // Kým ho advokát nezmení, kópia vznikne vedľa vybraného originálu.
  const [cloneParentChoice, setCloneParent] = useState<string | null>(null);
  const cloneParent = cloneParentChoice ?? parentFolderOf(value);
  const request = (): OnboardingPlanRequest =>
    existing
      ? {
          action: "existing",
          root: value,
          mode,
          title: existingClientTitle(value),
          clientType: type,
          jurisdiction: base.jurisdiction,
          date: today(),
          language: docLanguage,
          confirmUnknownClient: confirmedClient,
          ...(mode === "map" ? { memoryPath, identityAnchor } : {}),
          ...(mode === "trial_clone" ? { cloneParent } : {}),
        }
      : {
          action: "client",
          parent: clientParent,
          name: value,
          title: value,
          clientType: type,
          jurisdiction: base.jurisdiction,
          date: today(),
          language: docLanguage,
        };
  const valid = clientFormValid({
    existing, value, clientParent, mode, memoryPath, identityAnchor, cloneParent, confirmedWrite, confirmedClient,
  });
  return (
    <>
      <h2 className="text-xl font-semibold">{existing ? tr("attachTitle") : tr(addingClient ? "newClient" : "client")}</h2>
      <div className="flex gap-2">
        <Button
          variant={!existing ? "default" : "outline"}
          onClick={() => setExisting(false)}
        >
          {tr("new")}
        </Button>
        <Button
          variant={existing ? "default" : "outline"}
          onClick={() => setExisting(true)}
        >
          {tr("existing")}
        </Button>
      </div>
      {field(
        existing ? tr("original") : tr("name"),
        existing ? (
          <PathInput value={value} onChange={setValue} />
        ) : (
          <Input value={value} onChange={(e) => setValue(e.target.value)} />
        ),
      )}
      {!existing
        ? field(
            tr("parent"),
            <PathInput value={clientParent} onChange={setClientParent} />,
          )
        : null}
      {existing ? (
        <fieldset className="grid gap-2" data-lawoss-existing-modes>
          <legend className="mb-1.5 text-sm font-medium">{tr("modeQuestion")}</legend>
          {EXISTING_MODES.map((x) => (
            <label key={x} className="lw-onb-inset flex gap-3 text-sm" data-mode={x}>
              <input
                type="radio"
                name="lawoss-existing-mode"
                value={x}
                checked={mode === x}
                onChange={() => setMode(x)}
              />
              <span className="grid gap-1">
                <span className="font-medium">{tr(x)}</span>
                <span className="text-muted-foreground">{tr(EXISTING_MODE_HELP[x])}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {existing && mode === "trial_clone" ? (
        <div className="grid gap-1.5">
          {field(
            tr("cloneParent"),
            <PathInput value={cloneParent} onChange={setCloneParent} />,
          )}
          {value.trim() && cloneParent.trim() ? (
            <p className="break-all text-sm text-muted-foreground" data-lawoss-clone-target>
              {tr("cloneTarget")}: {cloneTargetOf(cloneParent, value, today())}
            </p>
          ) : null}
        </div>
      ) : null}
      {existing && mode === "convert" ? (
        <label className="flex gap-2 text-sm">
          <input
            type="checkbox"
            checked={confirmedWrite}
            onChange={(event) => setConfirmedWrite(event.target.checked)}
          />
          {tr("convertConfirm")}
        </label>
      ) : null}
      {existing && mode === "map" ? (
        <div className="lw-onb-inset grid gap-3">
          <p className="text-sm text-muted-foreground">{tr("mapHelp")}</p>
          {field(
            tr("memory"),
            <Input
              value={memoryPath}
              onChange={(e) => setMemoryPath(e.target.value)}
            />,
          )}
          {field(
            tr("anchor"),
            <Input
              value={identityAnchor}
              onChange={(e) => setIdentityAnchor(e.target.value)}
            />,
          )}
        </div>
      ) : null}
      {field(
        tr("documentLanguage"),
        <DocumentLanguageSelect
          value={docLanguage}
          onChange={setDocLanguage}
        />,
      )}
      {existing && mode !== "map" ? (
        <label className="flex gap-2 text-sm">
          <input
            type="checkbox"
            checked={confirmedClient}
            onChange={(event) => setConfirmedClient(event.target.checked)}
          />
          {tr("confirmClient")}
        </label>
      ) : null}
      {field(
        tr("type"),
        <select
          className="lw-onb-select"
          value={type}
          onChange={(e) => setType(e.target.value as ClientType)}
        >
          <option value="po">{tr("company")}</option>
          <option value="fo">{tr("person")}</option>
          <option value="fo-podnikatel">{tr("soleTrader")}</option>
          <option value="iny">{tr("other")}</option>
        </select>,
      )}
      <Button disabled={busy || !valid} onClick={() => void onPlan(request())}>
        {tr("preview")}
      </Button>
    </>
  );
}
export function Matter({
  title: heading,
  clientTitle,
  base,
  locale,
  tr,
  busy,
  onPlan,
  onClientChange,
  onSubjectChange,
  nav,
  chooserOpen = false,
}: {
  title: string;
  clientTitle: string;
  /** Zrušiť / Späť a Teraz preskočiť pri nadpise: v päte dlhého formulára boli až pod okrajom okna (test 19. 10. 2026). */
  nav?: ReactNode;
  /** Po chybe sa zbalená voľba klienta otvorí: veta chyby odkazuje na tlačidlo „Vybrať priečinok“ v nej. */
  chooserOpen?: boolean;
  base: OnboardingProfile;
  locale: Language;
  tr: (key: string) => string;
  busy: boolean;
  onPlan: (r: OnboardingPlanRequest) => Promise<void>;
  onClientChange: (clientRoot: string) => Promise<void>;
  onSubjectChange: (subjectRoot: string | null) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  // Predvolená oblasť v jazyku rozhrania (test alfy 10. 11. 2026: slovenský formulár ponúkal „General“).
  const [area, setArea] = useState(DEFAULT_MATTER_AREA[locale]);
  const [subject, setSubject] = useState("");
  const [kind, setKind] = useState<MatterKind>("contentious");
  const [documentLanguage, setDocumentLanguage] = useState<DocumentLanguage>(
    documentLanguageForUi(locale),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [selectedClientPath, setSelectedClientPath] = useState(
    base.clientRoot ?? "",
  );
  const [subjectMode, setSubjectMode] = useState<"none" | "existing" | "new">(
    base.subjectRoot ? "existing" : "none",
  );
  const [selectedSubjectRoot, setSelectedSubjectRoot] = useState(
    base.subjectRoot ?? "",
  );
  const [observedSubjectRoot, setObservedSubjectRoot] = useState(
    base.subjectRoot ?? "",
  );
  const [subjectTouched, setSubjectTouched] = useState(false);
  const root = base.clientRoot ?? "";
  const trial = base.trial === true;
  const parent =
    subjectMode === "existing" && selectedSubjectRoot
      ? selectedSubjectRoot
      : root;
  const needsSubject = subjectMode === "new" && subject.trim();
  useEffect(() => {
    if (root && !selectedClientPath) setSelectedClientPath(root);
  }, [root, selectedClientPath]);
  useEffect(() => {
    if (!base.subjectRoot || base.subjectRoot === observedSubjectRoot) return;
    setObservedSubjectRoot(base.subjectRoot);
    if (!subjectTouched || subjectMode === "new") {
      setSelectedSubjectRoot(base.subjectRoot);
      setSubjectMode("existing");
      setSubjectTouched(true);
    }
  }, [base.subjectRoot, observedSubjectRoot, subjectMode, subjectTouched]);
  const chooseSubjectMode = (mode: "none" | "existing" | "new") => {
    setSubjectMode(mode);
    setSubjectTouched(true);
    if (mode === "none" || mode === "new") {
      setSelectedSubjectRoot("");
      if (mode === "none") setSubject("");
      void onSubjectChange(null);
    }
  };
  const clientChooser = (
    <div className="grid gap-2">
      <PathInput
        value={selectedClientPath}
        onChange={setSelectedClientPath}
      />
      <Button
        type="button"
        variant="outline"
        disabled={
          busy || !selectedClientPath.trim() || selectedClientPath === root
        }
        onClick={() => {
          setSubject("");
          setSubjectMode("none");
          setSelectedSubjectRoot("");
          setSubjectTouched(true);
          setTitle("");
          setConfirmed(false);
          void onClientChange(selectedClientPath);
        }}
      >
        {tr("useClient")}
      </Button>
    </div>
  );
  return (
    <>
      <ScreenHead title={heading}>{nav ? <div className="flex flex-wrap gap-2">{nav}</div> : null}</ScreenHead>
      <div className="lw-onb-inset grid gap-1" data-lawoss-matter-client>
        {root ? (
          <>
            <p className="text-sm text-muted-foreground">{tr("matterUnder")}</p>
            <p className="text-lg font-semibold">{clientTitle || root}</p>
            <p className="break-all text-xs text-muted-foreground">{root}</p>
          </>
        ) : (
          <p className="text-sm">{tr("noClientYet")}</p>
        )}
      </div>
      {/* Klient z kontextu (karta klienta, bočný strom, otvorený klient) je vybraný; iného klienta treba rozbaliť.
          Bez klienta sa formulár pýta hneď (test 19. 10. 2026). */}
      {root ? (
        <details className="grid gap-2 text-sm" data-lawoss-other-client="" open={chooserOpen}>
          <summary className="cursor-pointer font-medium">{tr("otherClient")}</summary>
          <div className="mt-2">{clientChooser}</div>
        </details>
      ) : (
        field(tr("client"), clientChooser)
      )}
      {trial ? (
        <div className="lw-status warn">
          <FileWarning className="mb-2 size-5" />
          <p>{tr("trial")}</p>
          {root ? <TriageEntry root={root} className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium underline underline-offset-4" /> : null}
          <label className="mt-3 flex gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {tr("trialConfirm")}
          </label>
        </div>
      ) : null}
      {field(
        tr("name"),
        <Input value={title} onChange={(e) => setTitle(e.target.value)} />,
      )}
      {field(
        tr("area"),
        <Input value={area} onChange={(e) => setArea(e.target.value)} />,
      )}
      {field(
        tr("subject"),
        <div className="grid gap-2">
          <select
            className="lw-onb-select"
            value={subjectMode}
            onChange={(event) =>
              chooseSubjectMode(
                event.target.value as "none" | "existing" | "new",
              )
            }
          >
            <option value="none">{tr("withoutSubject")}</option>
            {selectedSubjectRoot ? (
              <option value="existing">
                {tr("existingSubject")}: {selectedSubjectRoot}
              </option>
            ) : null}
            <option value="new">{tr("newSubject")}</option>
          </select>
          {subjectMode === "new" ? (
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          ) : null}
        </div>,
      )}
      {field(
        tr("documentLanguage"),
        <select
          className="lw-onb-select"
          value={documentLanguage}
          onChange={(e) =>
            setDocumentLanguage(e.target.value as DocumentLanguage)
          }
        >
          <option value="sk">SK</option>
          <option value="cs">CS</option>
          <option value="en">EN</option>
        </select>,
      )}
      {field(
        tr("kind"),
        <select
          className="lw-onb-select"
          value={kind}
          onChange={(e) => setKind(e.target.value as MatterKind)}
        >
          <option value="contentious">{tr("contentious")}</option>
          <option value="non_contentious">{tr("non_contentious")}</option>
        </select>,
      )}
      {needsSubject ? (
        <Button
          disabled={busy || !root}
          onClick={() =>
            void onPlan({
              action: "subject",
              clientRoot: root,
              name: subject,
              title: subject,
            })
          }
        >
          {tr("subjectPlan")}
        </Button>
      ) : (
        <Button
          disabled={busy || !root || !title || (trial && !confirmed)}
          onClick={() =>
            void onPlan({
              action: "matter",
              clientRoot: root,
              parent,
              title,
              date: today(),
              kind,
              area,
              jurisdiction: base.jurisdiction,
              // Karta veci nesie meno subjektu (priečinok), nie cestu tohto počítača.
              ...(subjectMode === "existing" && selectedSubjectRoot
                ? { subject: folderName(selectedSubjectRoot) }
                : {}),
              language: documentLanguage,
            })
          }
        >
          {tr("preview")}
        </Button>
      )}
    </>
  );
}
const documentLanguageForUi = (language: Language): DocumentLanguage =>
  language === "de" ? "en" : language;
