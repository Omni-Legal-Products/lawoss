import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  BookOpenCheck, Check, ChevronDown, CircleUserRound, Download, FileText, FolderTree, Globe, HardDrive, Loader2, RefreshCw, Settings2, ShieldCheck, Sparkles,
} from "lucide-react";
import { resolveBrandIconSrc } from "@/react-app/design-system/extension-icon-src";
import { GoogleMark } from "../integrations/library-navigation";
import type { ImportedPlugin } from "../../../app/lib/extension-imports";
import type { LegalworkClaudePluginPreview } from "../../../app/lib/legalwork-server";
import type { Jurisdiction } from "../onboarding/api";
import { useOfficeJurisdiction } from "./bundles-panel";
import { bundleEntries, officeBundles } from "./base-pack";
import { getMarketplaceCatalog, MARKETPLACE_SNAPSHOT, marketplaceCategories, type MarketplaceEntry } from "./catalog";
import { catalogUpdateState, installedProvenance } from "./installed-plugin";
import type { InstallOutcome, LawossMarketplaceApi, MarketplaceView } from "./marketplace-api";
import { catalogPluginId, catalogPluginUrl, installCatalogEntry, type BasePackResult, type CatalogActions, type InstallResult } from "./native-actions";
import { PluginIcon } from "./plugin-visuals";
import { globalInstalledIds, installGlobalEntries, useLawossMarketplace } from "./use-lawoss-marketplace";
import { MarketplaceIntro } from "./marketplace-offer";
import { FileDecisionForm, LegacyInstallsPanel, MarketplaceUpdatesPanel, useGlobalRemove } from "./updates-panel";
import { filterCatalogEntries } from "./catalog-search";

export { RecommendedBundlesPanel } from "./bundles-panel";

type Props = CatalogActions & {
  workspaceName: string;
  busy: boolean;
  loading: boolean;
  error: unknown;
  plugins: ImportedPlugin[];
  skills?: ReadonlyArray<{ name: string; path: string; scope?: "global" | "project" }>;
  googleOnly?: boolean;
  previewPlugin: (url: string) => Promise<LegalworkClaudePluginPreview>;
  /** Jurisdikcia kancelárie, ak ju volajúci pozná (testy); inak sa načíta z profilu onboardingu. */
  jurisdiction?: Jurisdiction;
  /** Test seam; predvolene klient lokálneho servera (`/lawoss/marketplace`). */
  marketplaceApi?: LawossMarketplaceApi | null;
};

type Target = "global" | "workspace";

type CardContext = Props & {
  target: Target;
  api: LawossMarketplaceApi | null;
  view: MarketplaceView | null;
  refreshAll: () => Promise<void>;
};

/** Content only: native Settings owns workspace, permissions, install lifecycle and connection status. */
export function NativeCatalog(props: Props) {
  const locale = useLocale();
  const catalog = getMarketplaceCatalog(locale);
  const marketplace = useLawossMarketplace({ api: props.marketplaceApi, workspaceId: props.workspaceId || null, checkOnOpen: !props.googleOnly });
  const [target, setTarget] = useState<Target>("global");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "installed">("all");
  const globalReady = Boolean(marketplace.api);
  const effectiveTarget: Target = globalReady ? target : "workspace";
  const refreshAll = async () => {
    await Promise.allSettled([marketplace.refresh(), props.refresh()]);
  };
  const context: CardContext = { ...props, target: effectiveTarget, api: marketplace.api, view: marketplace.view, refreshAll };
  // The cloud plugin list merges two registries. The host view keeps their scopes separate.
  const installedGlobal = marketplace.view
    ? globalInstalledIds(marketplace.view, catalog)
    : new Set(catalog.filter(entry => installedPlugin(props, entry)?.scope === "global").map(entry => entry.id));
  const folderPlugins = marketplace.view?.workspace ?? (props.error ? [] : props.plugins.filter(plugin => !plugin.scope));
  const inFolder = (entry: MarketplaceEntry) => folderPlugins.some(plugin => plugin.pluginId === catalogPluginId(entry));
  const availableOkf = props.skills?.filter(skill => OKF_SKILLS.includes(skill.name));
  const hasInstall = (entry: MarketplaceEntry) => entry.install.action === "okf"
    ? Boolean(availableOkf?.length) : installedGlobal.has(entry.id) || inFolder(entry);
  const filtered = props.googleOnly ? catalog.filter(entry => entry.id === "google-workspace-gog")
    : filterCatalogEntries(catalog, search).filter(entry => filter === "all" || hasInstall(entry));
  const targetPicker = <TargetPicker target={effectiveTarget} globalReady={globalReady} workspaceName={props.workspaceName} onChange={setTarget} />;
  if (props.googleOnly) {
    return <section aria-label={t("lawoss.integrations.catalog.title", locale)} data-lawoss-marketplace="" className="space-y-4">
      {props.error ? <p role="alert" className="text-sm text-red-11">{t("lawoss.integrations.catalog.load_error", locale, { detail: props.error instanceof Error ? props.error.message : String(props.error) })}</p> : null}
      {filtered.map(entry => <CatalogCard key={entry.id} entry={entry} context={context} targetPicker={targetPicker}
        installedGlobal={installedGlobal.has(entry.id)} installed={inFolder(entry)} />)}
    </section>;
  }
  const row = (entry: MarketplaceEntry) => <CatalogRow key={entry.id} entry={entry} context={context} onTarget={setTarget} globalReady={globalReady}
    installedGlobal={installedGlobal.has(entry.id)}
    installed={entry.install.action === "okf" ? availableOkf?.length === OKF_SKILLS.length : inFolder(entry)} />;
  const hasUpdates = Boolean(marketplace.view?.updates.length);
  return <section aria-label={t("lawoss.integrations.catalog.title", locale)} data-lawoss-marketplace="" className="space-y-5">
    <header className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-dls-text">{MARKETPLACE_SNAPSHOT.name}</h2>
        <p className="mt-0.5 text-sm text-dls-secondary">{t("lawoss.marketplace.catalog.tagline", locale)}</p>
      </div>
      {hasUpdates ? <a href="#lawoss-marketplace-manage" data-lawoss-updates-hint="" className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(201,162,74,0.45)] bg-[var(--lw-gold-ink)] px-3 py-1 text-xs font-medium text-dls-text">
        <RefreshCw aria-hidden className="size-3.5" />{t("lawoss.marketplace.row.updates_count", locale, { count: marketplace.view?.updates.length ?? 0 })}
      </a> : null}
    </header>
    {props.error ? <p role="alert" className="text-sm text-red-11">{t("lawoss.integrations.catalog.load_error", locale, { detail: props.error instanceof Error ? props.error.message : String(props.error) })}</p> : null}
    <BasePackBanner jurisdiction={props.jurisdiction} installed={installedGlobal} permitted={globalReady} busy={props.busy}
      install={(entries) => installGlobalEntries(marketplace.api!, entries)} onInstalled={refreshAll} />
    <div className="flex flex-wrap items-center gap-2">
      <Input type="search" className="w-full sm:max-w-72" value={search} onChange={event => setSearch(event.target.value)}
        aria-label={t("lawoss.integrations.catalog.search", locale)} placeholder={t("lawoss.integrations.catalog.search", locale)} />
      <div className="flex gap-1 rounded-[var(--lw-radius-lg)] border border-dls-border bg-dls-surface p-0.5">
        <Button size="sm" variant={filter === "all" ? "secondary" : "ghost"} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>{t("lawoss.integrations.catalog.all_title", locale)}</Button>
        <Button size="sm" variant={filter === "installed" ? "secondary" : "ghost"} aria-pressed={filter === "installed"} onClick={() => setFilter("installed")}>{t("catalog.installed", locale)}</Button>
      </div>
    </div>
    {!filtered.length ? <p role="status" className="py-3 text-sm text-dls-secondary">{t("lawoss.integrations.catalog.no_matches", locale)}</p> : null}
    {marketplaceCategories(locale).filter((category) => category.kind !== "bundles").map((category) => {
      const entries = filtered.filter((entry) => entry.category === category.id);
      return entries.length ? <CatalogSection key={category.id} id={category.id} label={category.label}>{entries.map(row)}</CatalogSection> : null;
    })}
    {filtered.some(entry => entry.install.action === "okf") ? <CatalogSection id="bundled" label={t("lawoss.integrations.catalog.bundled_section", locale)}>
      {filtered.filter((entry) => entry.install.action === "okf").map(row)}
    </CatalogSection> : null}
    <details id="lawoss-marketplace-manage" open={hasUpdates} className="group rounded-[var(--lw-radius-xl)] border border-dls-border bg-dls-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-dls-text [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-2"><Settings2 aria-hidden className="size-4 text-dls-secondary" />{t("lawoss.marketplace.manage.title", locale)}</span>
        <ChevronDown aria-hidden className="size-4 text-dls-secondary transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 border-t border-dls-border p-3">
        <MarketplaceUpdatesPanel api={marketplace.api} view={marketplace.view} checking={marketplace.checking} error={marketplace.error}
          onCheck={() => void marketplace.check("manual")}
          onWeeklyChange={(enabled) => void marketplace.setWeeklyCheck(enabled)}
          onChanged={refreshAll} />
        <LegacyInstallsPanel api={marketplace.api} workspaceId={props.workspaceId} workspaceName={props.workspaceName}
          plugins={marketplace.view?.workspace ?? []} onChanged={refreshAll} />
      </div>
    </details>
    <MarketplaceIntro />
  </section>;
}

function TargetPicker({ target, globalReady, workspaceName, onChange }: { target: Target; globalReady: boolean; workspaceName: string; onChange: (target: Target) => void }) {
  const locale = useLocale();
  return <fieldset data-lawoss-target={target} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-dls-text">
    <legend className="mb-1 text-xs text-dls-secondary">{t("lawoss.marketplace.target.label", locale)}</legend>
    <label className="flex items-center gap-2">
      <input type="radio" name="lawoss-install-target" className="accent-[var(--lw-gold)]" checked={target === "global"} disabled={!globalReady} onChange={() => onChange("global")} />
      {t("lawoss.marketplace.target.global", locale)}
    </label>
    <label className="flex items-center gap-2">
      <input type="radio" name="lawoss-install-target" className="accent-[var(--lw-gold)]" checked={target === "workspace"} onChange={() => onChange("workspace")} />
      {t("lawoss.marketplace.target.workspace", locale, { name: workspaceName || t("lawoss.integrations.catalog.workspace", locale) })}
    </label>
  </fieldset>;
}

function CatalogSection({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div data-lawoss-category={id} className="space-y-2.5">
    <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-dls-secondary">{label}</h3>
    <div className="grid gap-2 @min-[760px]/integrations:grid-cols-2 @min-[1400px]/integrations:grid-cols-3">{children}</div>
  </div>;
}

const GOLD_BUTTON = "bg-[var(--lw-gold)] text-[#141008] hover:bg-[var(--lw-gold)]/90 disabled:opacity-50";

/**
 * Základ jurisdikcie kancelárie jedným klikom: chýbajúce doplnky z odporúčaného balíka.
 * Inštaluje sa až po kliknutí advokáta (sťahuje z GitHubu), výber po jednom ponúka zoznam pod ním.
 */
function BasePackBanner(props: { jurisdiction?: Jurisdiction; installed: ReadonlySet<string>; permitted: boolean; busy: boolean;
  install: (entries: MarketplaceEntry[]) => Promise<BasePackResult>; onInstalled: () => Promise<void> }) {
  const locale = useLocale();
  const jurisdiction = useOfficeJurisdiction(props.jurisdiction);
  const catalog = getMarketplaceCatalog(locale);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const bundle = officeBundles(jurisdiction)[0];
  if (!bundle) return null;
  const entries = bundleEntries(bundle, catalog);
  const missing = entries.filter((entry) => !props.installed.has(entry.id));
  if (!missing.length && !message) return null;
  const run = async () => {
    setWorking(true); setMessage(null);
    try {
      const result = await props.install(missing);
      await props.onInstalled();
      const failed = result.failed.map((item) => entries.find((entry) => entry.id === item.id)?.name ?? item.id);
      setMessage(failed.length
        ? { ok: false, text: t("lawoss.integrations.base.failed_list", locale, { names: failed.join(", ") }) }
        : { ok: true, text: t("lawoss.marketplace.base.done", locale) });
    } catch (failure) { setMessage({ ok: false, text: failure instanceof Error ? failure.message : String(failure) }); }
    finally { setWorking(false); }
  };
  return <article data-lawoss-base-pack={bundle.id} className="flex flex-wrap items-center gap-4 rounded-[var(--lw-radius-xl)] border border-[rgba(201,162,74,0.38)] bg-[linear-gradient(110deg,rgba(201,162,74,0.16),rgba(201,162,74,0.03)_65%)] px-4 py-3.5">
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--lw-gold-ink)] text-[var(--lw-gold)]"><Sparkles className="size-5" /></span>
    <div className="min-w-0 flex-1">
      <h3 className="text-sm font-semibold text-dls-text">{bundle.title[locale]}</h3>
      <p className="mt-0.5 text-xs text-dls-secondary">{missing.length ? missing.map((entry) => entry.name).join(" · ") : null}</p>
      {message ? <p role={message.ok ? "status" : "alert"} className="mt-1 text-xs text-dls-secondary">{message.text}</p> : null}
    </div>
    {missing.length ? <Button className={GOLD_BUTTON} disabled={working || props.busy || !props.permitted} onClick={() => void run()}>
      {working ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Download aria-hidden className="size-4" />}
      {working ? t("lawoss.marketplace.bundles.installing", locale) : t("lawoss.marketplace.base.install", locale, { count: missing.length })}
    </Button> : null}
  </article>;
}

/** Jeden doplnok: ikona, názov, jedna veta a jedno tlačidlo. Podrobnosti a súhlas sú v dialógu. */
function CatalogRow({ entry, context, installed, installedGlobal, globalReady, onTarget }: {
  entry: MarketplaceEntry; context: CardContext; installed: boolean; installedGlobal: boolean; globalReady: boolean; onTarget: (target: Target) => void;
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<InstallResult | null>(null);
  const removal = useGlobalRemove(context.api, context.refreshAll);
  const okf = entry.install.action === "okf";
  const global = entry.install.action === "plugin" && context.target === "global";
  const permitted = global
    ? Boolean(context.api)
    : Boolean(context.workspaceId) && (okf ? context.canInstallSkills : context.canInstallPlugin);
  const done = installedGlobal || installed;
  const updatable = Boolean(context.view?.updates.some((update) => update.pluginId === catalogPluginId(entry)));
  const target = okf ? "workspace" : context.target;
  return <article data-lawoss-entry={entry.id} data-lawoss-row-target={target}
    className="min-w-0 space-y-2 rounded-[var(--lw-radius-xl)] border border-dls-border bg-dls-surface p-3 transition-colors hover:border-[rgba(201,162,74,0.35)]">
    <div className="flex min-w-0 items-center gap-3">
    <PluginIcon entry={entry} />
    <div className="min-w-0 flex-1">
      <h4 className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm font-semibold leading-snug text-dls-text">
        {/* LAWOSS (MČ 19. 12.): celý názov, zalomí sa namiesto skrátenia */}
        <span className="min-w-0 [overflow-wrap:anywhere]">{entry.name}</span>
        {entry.featured ? <span className="shrink-0 rounded-full border border-[var(--lw-gold)] bg-[var(--lw-accent-soft)] px-1.5 text-[10px] font-medium text-dls-text">{t("lawoss.marketplace.badge.featured", locale)}</span> : null}
        {entry.jurisdictions.map((code) => <span key={code} data-lawoss-jurisdiction={code} className="shrink-0 rounded-full border border-dls-border px-1.5 text-[10px] font-medium text-dls-secondary">{code}</span>)}
      </h4>
      <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-dls-secondary" title={entry.description}>{entry.description}</p>
      {status && (status.message || status.messageKey) ? <p role={status.ok ? "status" : "alert"} className="mt-0.5 text-xs text-dls-secondary">{status.messageKey ? t(status.messageKey, locale) : status.message}</p> : null}
    </div>
    {done ? <Button size="sm" variant="outline" onClick={() => setOpen(true)}
      data-lawoss-installed={installedGlobal ? "global" : "workspace"}
      className={cn("shrink-0", updatable ? "border-[rgba(201,162,74,0.45)] text-[var(--lw-gold)]" : "border-[rgba(74,222,128,0.28)] text-green-11")}>
      {updatable ? <RefreshCw aria-hidden className="size-3.5" /> : <Check aria-hidden className="size-3.5" />}
      {t(updatable ? "lawoss.marketplace.row.update" : "lawoss.marketplace.row.installed", locale)}
    </Button> : <Button size="sm" className={cn("shrink-0", GOLD_BUTTON)} disabled={context.busy || !permitted} onClick={() => setOpen(true)}>
      <Download aria-hidden className="size-3.5" />{t("lawoss.marketplace.row.install", locale)}
    </Button>}
    </div>
    {open ? <InstallDialog entry={entry} context={context} installed={installed} installedGlobal={installedGlobal} globalReady={globalReady}
      removal={removal} onTarget={onTarget} onClose={() => setOpen(false)}
      onResult={(result) => { setStatus(result); if (result.ok) setOpen(false); }} /> : null}
    {removal.queue.pending.map((item) => <FileDecisionForm key={item.id} title={item.title} changes={item.changes} mode={item.mode}
      onCancel={() => removal.queue.done(item.id)}
      onConfirm={(resolutions) => void item.retry(resolutions).catch((error: unknown) => setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) }))} />)}
  </article>;
}

/** Jediné potvrdenie inštalácie: čo doplnok robí, pre koho, a technické podrobnosti na rozbalenie. */
function InstallDialog({ entry, context, installed, installedGlobal, globalReady, removal, onTarget, onClose, onResult }: {
  entry: MarketplaceEntry; context: CardContext; installed: boolean; installedGlobal: boolean; globalReady: boolean;
  removal: ReturnType<typeof useGlobalRemove>; onTarget: (target: Target) => void; onClose: () => void; onResult: (result: InstallResult) => void;
}) {
  const locale = useLocale();
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState<LegalworkClaudePluginPreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const okf = entry.install.action === "okf";
  const skillOnly = entry.kind === "skill";
  const global = entry.install.action === "plugin" && context.target === "global";
  const workspaceName = context.workspaceName || t("lawoss.integrations.catalog.workspace", locale);
  const okfCount = context.skills?.filter(skill => OKF_SKILLS.includes(skill.name)).length;
  const permitted = global
    ? Boolean(context.api)
    : Boolean(context.workspaceId) && (okf ? context.canInstallSkills : context.canInstallPlugin);
  const needsPreview = entry.install.action === "plugin" && !global;
  // Do priečinka sa inštaluje len zobrazený obsah balíka: načíta sa sám pri otvorení, bez ďalšieho kliku.
  useEffect(() => {
    if (!needsPreview || !context.workspaceId) return;
    let current = true;
    setPreview(null);
    context.previewPlugin(catalogPluginUrl(entry))
      .then((value) => { if (current) setPreview(value); })
      .catch((error: unknown) => { if (current) setFailure(error instanceof Error ? error.message : String(error)); });
    return () => { current = false; };
  }, [needsPreview, context.workspaceId, entry.id]);
  const install = async () => {
    setWorking(true); setFailure(null);
    try {
      if (global && context.api) {
        const outcome = await context.api.install(catalogPluginUrl(entry));
        await context.refreshAll();
        onResult({ ok: true, message: installMessage(outcome, locale) });
      } else {
        const result = await installCatalogEntry(entry, context);
        if (result.ok) onResult(result); else setFailure(result.messageKey ? t(result.messageKey, locale) : result.message);
      }
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { setWorking(false); }
  };
  const uninstall = async () => {
    setWorking(true); setFailure(null);
    try {
      const saved = (files: string[]): InstallResult => ({ ok: true, message: t("lawoss.marketplace.updates.backups_note", locale, { files: files.join(", ") }) });
      const backups = await removal.remove(catalogPluginId(entry), entry.name, (files) => onResult(saved(files)));
      // Upravené súbory rieši formulár v riadku (`FileDecisionForm`), dialóg sa preto zavrie hneď.
      onResult(backups.length ? saved(backups) : { ok: true, message: "" });
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { setWorking(false); }
  };
  const facts: Array<{ Icon: typeof HardDrive; text: string }> = okf
    ? [{ Icon: FolderTree, text: t("lawoss.marketplace.dialog.fact_okf", locale, { name: workspaceName }) }]
    : skillOnly
      ? [{ Icon: BookOpenCheck, text: t("lawoss.marketplace.dialog.fact_skill", locale) }]
      : [{ Icon: HardDrive, text: t("lawoss.marketplace.dialog.fact_local", locale) }, { Icon: Globe, text: t("lawoss.marketplace.dialog.fact_network", locale) }];
  facts.push({ Icon: ShieldCheck, text: t("lawoss.marketplace.dialog.fact_gate", locale) });
  const done = okf ? installed : installedGlobal || (installed && !global);
  const confirmLabel = okf && Boolean(okfCount) ? t("lawoss.integrations.okf_restore", locale) : t("lawoss.marketplace.row.install", locale);
  const blocked = working || context.busy || !permitted || (needsPreview && !preview);
  return <Dialog open onOpenChange={(next) => { if (!next && !working) onClose(); }}>
    <DialogContent data-lawoss-install-dialog={entry.id} className="sm:max-w-[30rem]">
      <DialogHeader className="gap-3">
        <PluginIcon entry={entry} size="lg" />
        <DialogTitle className="text-lg">{done ? entry.name : t("lawoss.marketplace.dialog.title", locale, { name: entry.name })}</DialogTitle>
        <DialogDescription>{entry.description}</DialogDescription>
      </DialogHeader>
      <ul className="space-y-2.5">
        {facts.map(({ Icon, text }) => <li key={text} className="flex items-start gap-2.5 text-sm text-dls-text"><Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--lw-gold)]" />{text}</li>)}
      </ul>
      {entry.install.action === "plugin" && !installedGlobal
        ? <div className="rounded-[var(--lw-radius-lg)] border border-dls-border bg-dls-surface px-3 py-2.5">
            <TargetPicker target={context.target} globalReady={globalReady} workspaceName={context.workspaceName} onChange={onTarget} />
          </div> : null}
      {needsPreview && preview?.warnings.length ? preview.warnings.map((warning) => <p key={warning} role="alert" className="text-xs text-red-11">{warning}</p>) : null}
      {!permitted ? <p className="text-xs text-dls-secondary">{t("lawoss.integrations.catalog.permission_hint", locale)}</p> : null}
      {failure ? <p role="alert" className="text-sm text-red-11">{failure}</p> : null}
      <details className="text-xs text-dls-secondary">
        <summary className="cursor-pointer select-none text-dls-secondary underline underline-offset-2">{t("lawoss.marketplace.dialog.details", locale)}</summary>
        <div className="mt-2 space-y-1.5">
          <p>{global ? t("lawoss.marketplace.target.scope_global", locale) : t("lawoss.integrations.catalog.scope", locale, { name: workspaceName })}</p>
          <p className="break-all">{t("lawoss.integrations.catalog.source", locale, { source: `${entry.source.repository}@${entry.source.ref}` })}</p>
          {entry.dependencies.length ? <p>{t("lawoss.integrations.catalog.requires", locale, { dependencies: entry.dependencies.join(", ") })}</p> : null}
          <p>{entry.humanGate}</p>
          {okf ? <p>{t("lawoss.integrations.catalog.okf_install", locale)}</p> : null}
          <VersionLine entry={entry} context={context} />
          {needsPreview ? preview
            ? <ul className="list-disc pl-4">{preview.components.map((component) => <li key={`${component.type}:${component.name}`}>{component.name} ({component.type})</li>)}</ul>
            : !failure ? <p role="status">{t("lawoss.integrations.catalog.working", locale)}</p> : null : null}
        </div>
      </details>
      <DialogFooter className="sm:justify-between">
        {installedGlobal && context.api ? <GlobalRemoveAction name={entry.name} locale={locale} disabled={working} confirming={confirmRemove}
          onRequest={() => setConfirmRemove(true)} onCancel={() => setConfirmRemove(false)}
          onConfirm={() => { setConfirmRemove(false); void uninstall(); }} /> : <span />}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="outline" disabled={working} onClick={onClose}>{t(done && !okf ? "common.close" : "lawoss.marketplace.decision.cancel", locale)}</Button>
          {done && !okf ? null : <Button className={GOLD_BUTTON} disabled={blocked} onClick={() => void install()}>
            {working ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}{working ? t("lawoss.integrations.catalog.working", locale) : confirmLabel}
          </Button>}
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
const OKF_SKILLS = ["novy-spis", "okf-pamat", "usporiadaj-spis", "roztried-spis", "vystup-dokumentu"];

function installedPlugin(props: Pick<Props, "error" | "plugins">, entry: MarketplaceEntry) {
  return props.error ? undefined : props.plugins.find((plugin) => plugin.pluginId === catalogPluginId(entry));
}

function CatalogCard({ entry, context, installed, installedGlobal, targetPicker }: { targetPicker?: ReactNode; entry: MarketplaceEntry; context: CardContext; installed: boolean; installedGlobal: boolean }) {
  const locale = useLocale();
  const [preview, setPreview] = useState<LegalworkClaudePluginPreview | null>(null);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState<InstallResult | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removal = useGlobalRemove(context.api, context.refreshAll);
  const okf = entry.install.action === "okf";
  const google = entry.id === "google-workspace-gog";
  const okfCount = context.skills?.filter(skill => OKF_SKILLS.includes(skill.name)).length;
  const global = entry.install.action === "plugin" && context.target === "global";
  const statusKnown = global ? Boolean(context.view) : Boolean(context.workspaceId) && !context.loading && !context.error;
  const permitted = global
    ? Boolean(context.api)
    : Boolean(context.workspaceId) && (entry.install.action === "okf" ? context.canInstallSkills : context.canInstallPlugin);
  const disabled = working || context.busy || !permitted;
  const showPreview = async () => {
    setWorking(true); setStatus(null); setPreview(null);
    try { setPreview(await context.previewPlugin(catalogPluginUrl(entry))); }
    catch (error) { setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) }); }
    finally { setWorking(false); }
  };
  const install = async () => {
    setWorking(true); setStatus(null);
    try {
      if (global && context.api) {
        const outcome = await context.api.install(catalogPluginUrl(entry));
        await context.refreshAll();
        setStatus({ ok: true, message: installMessage(outcome, locale) });
      } else {
        setStatus(await installCatalogEntry(entry, context));
      }
    }
    catch (error) { setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) }); }
    finally { setWorking(false); }
  };
  const uninstall = async () => {
    setWorking(true); setStatus(null);
    try {
      const showBackups = (files: string[]) => setStatus({ ok: true, message: t("lawoss.marketplace.updates.backups_note", locale, { files: files.join(", ") }) });
      const backups = await removal.remove(catalogPluginId(entry), entry.name, showBackups);
      if (backups.length) showBackups(backups);
    }
    catch (error) { setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) }); }
    finally { setWorking(false); }
  };
  const confirmLabel = global
    ? t("lawoss.marketplace.target.confirm_global", locale)
    : okf && Boolean(okfCount) ? t("lawoss.integrations.okf_restore", locale)
    : installed ? t("lawoss.integrations.catalog.confirm_update", locale) : t("lawoss.integrations.catalog.confirm_install", locale);
  const installStatus = <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-dls-secondary [&>span]:rounded-md [&>span]:bg-muted [&>span]:px-2 [&>span]:py-0.5">
        {google && !installedGlobal && !installed ? <span>{t(statusKnown ? "lawoss.integrations.install_available" : "lawoss.integrations.install_unknown", locale)}</span> : null}
        {installedGlobal ? <span data-lawoss-installed="global">{t("lawoss.marketplace.badge.global", locale)}</span> : null}
        {installed && !okf ? <span data-lawoss-installed="workspace">{installedGlobal ? t("lawoss.marketplace.badge.workspace", locale) : t("lawoss.integrations.catalog.installed", locale)}</span> : null}
      </div>;
  return <article data-lawoss-entry={entry.id} className={context.googleOnly
    ? "overflow-hidden rounded-2xl border border-dls-border bg-dls-surface shadow-sm"
    : "min-w-0 space-y-2 rounded-xl border border-dls-border bg-dls-surface p-3.5"}>
    {context.googleOnly ? <div className="space-y-5 border-b border-dls-border p-5 sm:p-7" style={{ backgroundImage: "linear-gradient(115deg, rgb(66 133 244 / 15%), rgb(66 133 244 / 4%) 60%, var(--lw-accent-soft))" }}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <div className="grid size-14 shrink-0 place-items-center rounded-2xl border border-blue-500/20 bg-background shadow-sm sm:size-16 [&>img]:size-8 sm:[&>img]:size-9"><GoogleMark /></div>
          <h2 className="text-xl font-semibold tracking-tight text-dls-text sm:text-2xl">{entry.name}</h2>
        </div>
        {installStatus}
      </div>
      <p className="max-w-2xl text-sm leading-relaxed text-dls-secondary">{t("lawoss.integrations.gog_summary", locale)}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-dls-text">
        {[{ slug: "gmail", name: "Gmail" }, { slug: "googlecalendar", name: t("lawoss.integrations.gog_calendar", locale) }, { slug: "googledrive", name: t("lawoss.integrations.gog_drive", locale) }].map(service =>
          <span key={service.slug} className="inline-flex items-center gap-1.5"><img alt="" className="size-4" src={resolveBrandIconSrc(undefined, service.slug)} />{service.name}</span>)}
        <span className="inline-flex items-center gap-1.5"><FileText className="size-4 text-blue-500" aria-hidden />{t("lawoss.integrations.gog_docs", locale)}</span>
      </div>
    </div> : <>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-dls-text">{google ? <GoogleMark /> : null}{entry.name}</h4>
          <p className="mt-1 flex flex-wrap gap-1">
            {entry.featured ? <span className="rounded-full border border-[var(--lw-gold)] bg-[var(--lw-accent-soft)] px-1.5 text-[10px] font-medium text-dls-text">{t("lawoss.marketplace.badge.featured", locale)}</span> : null}
            {entry.jurisdictions.map((code) => <span key={code} data-lawoss-jurisdiction={code} className="rounded-full border border-dls-border px-1.5 text-[10px] font-medium text-dls-secondary">{code}</span>)}
          </p>
        </div>
        {installStatus}
      </div>
      <p className="text-sm text-dls-secondary">{entry.description}</p>
    </>}
    <div className={context.googleOnly ? "space-y-5 p-5 sm:p-7" : "space-y-2"}>
    {google ? <div className="flex items-start gap-3 rounded-xl border border-dls-border bg-muted/25 p-3.5 text-sm text-dls-secondary">
      <CircleUserRound className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p className="font-semibold text-dls-text">{t("lawoss.integrations.gog_account", locale)}</p>
        <p className="mt-1 leading-relaxed">{t("lawoss.integrations.gog_check", locale)} <code className="inline-block select-all rounded border border-border bg-background px-1.5 text-xs text-dls-text">gog auth list --check</code></p>
      </div>
    </div> : null}
    {okf ? <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-dls-secondary">
      <p className="font-medium text-dls-text">{okfCount === undefined ? t("lawoss.integrations.okf_unknown", locale) : t("lawoss.integrations.okf_available", locale, { count: okfCount, total: OKF_SKILLS.length })}</p>
      <p className="mt-1">{t("lawoss.integrations.okf_scope", locale, { name: context.workspaceName || t("lawoss.integrations.catalog.workspace", locale) })}</p>
    </div> : null}
    <VersionLine entry={entry} context={context} />
    <details className="text-sm text-dls-secondary">
      {context.googleOnly ? <summary className="inline-flex cursor-pointer list-none items-center gap-2 rounded-full border border-[var(--lw-gold)] bg-[var(--lw-accent-soft)] px-4 py-2 font-medium text-dls-text hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <Download aria-hidden className="size-4" />{t(installed || installedGlobal ? "lawoss.integrations.gog_manage" : "lawoss.integrations.gog_install", locale)}<ChevronDown aria-hidden className="size-3.5" />
      </summary> : <summary className="cursor-pointer text-dls-text">{t("lawoss.integrations.catalog.plan", locale)}</summary>}
      <div className="mt-3 space-y-2">
        {targetPicker}
        <p>{global ? t("lawoss.marketplace.target.scope_global", locale) : t("lawoss.integrations.catalog.scope", locale, { name: context.workspaceName || t("lawoss.integrations.catalog.workspace", locale) })}</p>
        <p className="break-all">{t("lawoss.integrations.catalog.source", locale, { source: `${entry.source.repository}@${entry.source.ref}` })}</p>
        {entry.dependencies.length ? <p>{t("lawoss.integrations.catalog.requires", locale, { dependencies: entry.dependencies.join(", ") })}</p> : null}
        <p>{entry.humanGate}</p>
        {entry.install.action === "okf" ? <p>{t("lawoss.integrations.catalog.okf_install", locale)}</p> : <>
          <Button variant="outline" disabled={working || context.busy || !context.workspaceId} onClick={() => void showPreview()}>{t("lawoss.integrations.catalog.load_contents", locale)}</Button>
          {preview ? <div>
            <ul className="list-disc pl-5">{preview.components.map((component) => <li key={`${component.type}:${component.name}`}>{component.name} ({component.type})</li>)}</ul>
            {preview.warnings.map((warning) => <p key={warning} role="alert">{warning}</p>)}
          </div> : null}
        </>}
        {!permitted ? <p>{t("lawoss.integrations.catalog.permission_hint", locale)}</p> : null}
        {global && installedGlobal ? null : <Button variant="outline" disabled={disabled || (entry.install.action === "plugin" && !preview && !global)} onClick={() => void install()}>
          {working ? t("lawoss.integrations.catalog.working", locale) : confirmLabel}
        </Button>}
        {installedGlobal && context.api ? <GlobalRemoveAction name={entry.name} locale={locale} disabled={working || !context.api} confirming={confirmRemove}
          onRequest={() => setConfirmRemove(true)} onCancel={() => setConfirmRemove(false)}
          onConfirm={() => { setConfirmRemove(false); void uninstall(); }} /> : null}
        {removal.queue.pending.map((item) => <FileDecisionForm key={item.id} title={item.title} changes={item.changes} mode={item.mode}
          onCancel={() => removal.queue.done(item.id)}
          onConfirm={(resolutions) => void item.retry(resolutions).catch((error: unknown) => setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) }))} />)}
      </div>
    </details>
    {context.loading && entry.install.action === "plugin" ? <p role="status" className="text-xs text-dls-secondary">{t("lawoss.integrations.catalog.loading_status", locale)}</p> : null}
    {status ? <p role={status.ok ? "status" : "alert"} className="text-sm text-dls-secondary">{status.messageKey ? t(status.messageKey, locale) : status.message}</p> : null}
    </div>
  </article>;
}

/**
 * Odinštalovanie pre všetkých klientov (#255): tlačidlo len otvorí potvrdenie, doplnok sa odstráni až po ňom.
 * Upravené súbory potom ešte rieši `FileDecisionForm` (zálohovať alebo zahodiť).
 */
export function GlobalRemoveAction({ name, locale, disabled, confirming, onRequest, onCancel, onConfirm }: {
  name: string;
  locale: Language;
  disabled: boolean;
  confirming: boolean;
  onRequest: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return <>
    <Button variant="ghost" disabled={disabled} onClick={onRequest}>{t("lawoss.marketplace.remove.global", locale)}</Button>
    <ConfirmModal open={confirming} variant="danger"
      title={t("lawoss.marketplace.remove.confirm_title", locale, { name })}
      message={t("lawoss.marketplace.remove.confirm_description", locale)}
      confirmLabel={t("lawoss.marketplace.remove.global", locale)}
      cancelLabel={t("lawoss.marketplace.decision.cancel", locale)}
      onCancel={onCancel} onConfirm={onConfirm} />
  </>;
}

/** #510: inštalácia už nainštalovaného doplnku verziu nemení; novšiu verziu povie a pošle do Aktualizácií. */
export function installMessage(outcome: InstallOutcome, locale: Language): string {
  const update = outcome.update;
  const base = outcome.status === "installed"
    ? t("lawoss.marketplace.status.installed_global", locale)
    : update ? t("lawoss.marketplace.status.already_global_version", locale, { installed: update.installed ?? "?" }) : t("lawoss.marketplace.status.already_global", locale);
  return update ? `${base} ${t("lawoss.marketplace.status.update_available", locale, { available: update.available })}` : base;
}

/** Verzia v katalógu a nainštalovaná verzia (bez siete). */
function VersionLine({ entry, context }: { entry: MarketplaceEntry; context: CardContext }) {
  const locale = useLocale();
  if (!entry.version) return null;
  const plugin = context.view?.global.find((item) => item.pluginId === catalogPluginId(entry)) ?? installedPlugin(context, entry);
  const installed = plugin ? installedProvenance(plugin) : null;
  const state = plugin ? catalogUpdateState(entry, plugin) : null;
  // #510: the server offers the update (release or bundled catalog); the card points to it.
  const updatable = Boolean(plugin && context.view?.updates.some((update) => update.pluginId === plugin.pluginId));
  return <p data-lawoss-version={state ?? "available"} className="text-[11px] text-dls-secondary">
    {state === "newer" && installed?.version
      ? t("lawoss.integrations.catalog.version_newer", locale, { installed: installed.version, version: entry.version })
      : t("lawoss.integrations.catalog.version", locale, { version: entry.version })}
    {updatable ? <span data-lawoss-update-hint="" className="ml-1">{t("lawoss.integrations.catalog.version_update_hint", locale)}</span> : null}
  </p>;
}
