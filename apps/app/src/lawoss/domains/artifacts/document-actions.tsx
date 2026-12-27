/** @jsxImportSource react */
/**
 * LAWOSS: hlavička otvoreného dokumentu v riadku kariet. Názov aj zavretie už má karta, preto sa sem presunú len
 * stav uloženia a akcie. V úzkom paneli a na celej obrazovke ostáva pôvodná hlavička (MČ 27. 12. 2026).
 */
import { createContext, use, useLayoutEffect, useState } from "react";
import { Ellipsis, FileSearch } from "lucide-react";
import type { ReactNode } from "react";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { PanelEmptyState } from "@/react-app/design-system/panel-chrome";
import { t } from "@/i18n";

/** Miesto pre akcie v riadku kariet; `null` = dokument má vlastnú hlavičku. */
export const DocumentActionsTarget = createContext<HTMLElement | null>(null);

/** Užší riadok kariet by po pridaní akcií nenechal miesto na karty. */
export const MIN_DOCKED_WIDTH = 480;

/** Cieľ, kým je riadok kariet dosť široký. Šírka riadku nezávisí od toho, či v ňom akcie sú, takže nepreblikáva. */
export function useDocumentActionsTarget(): HTMLElement | null {
  const target = use(DocumentActionsTarget);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const strip = target?.parentElement;
    if (!strip) { setWide(false); return; }
    const measure = () => setWide(strip.clientWidth >= MIN_DOCKED_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [target]);
  return wide ? target : null;
}

export type DocumentAction = { id: string; label: string; icon: ReactNode; onClick: () => void; disabled?: boolean };

export type DocumentAutosave = { checked: boolean; onChange: (enabled: boolean) => void };

/** Automatické ukladanie v hlavičke dokumentu; v riadku kariet je v ponuke, stav uloženia ostáva viditeľný. */
export function DocumentAutosaveSwitch({ autosave }: { autosave?: DocumentAutosave }) {
  return autosave ? <label className="me-3 flex shrink-0 items-center gap-1.5 text-xs" title={t("artifact.autosave_description")}>
    <Switch size="sm" checked={autosave.checked} onCheckedChange={autosave.onChange} />
    {t("artifact.autosave")}
  </label> : null;
}

/** Menej časté akcie (stiahnuť, ukázať v priečinku): v hlavičke ikony, v riadku kariet ponuka. */
export function DocumentMoreActions({ items, autosave, docked }: { items: readonly DocumentAction[]; autosave?: DocumentAutosave; docked: boolean }) {
  if (!docked) return <>{items.map((item) => (
    <Button key={item.id} variant="ghost" size="icon-sm" onClick={item.onClick} disabled={item.disabled} title={item.label} aria-label={item.label}>{item.icon}</Button>
  ))}</>;
  if (!items.length && !autosave) return null;
  const label = t("lawoss.pdf_reader.actions");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" title={label} aria-label={label}><Ellipsis /></Button>} />
      <DropdownMenuContent align="end" className="w-auto">
        {autosave ? <>
          <DropdownMenuCheckboxItem checked={autosave.checked} onCheckedChange={autosave.onChange} title={t("artifact.autosave_description")}>{t("artifact.autosave")}</DropdownMenuCheckboxItem>
          {items.length ? <DropdownMenuSeparator /> : null}
        </> : null}
        {items.map((item) => <DropdownMenuItem key={item.id} onClick={item.onClick} disabled={item.disabled}>{item.icon}{item.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Server odpovie 404, keď súbor na ceste nie je (presunutý, premenovaný, zmazaný). */
export const isMissingFileError = (error: unknown): boolean => error instanceof LegalworkServerError && error.status === 404 && error.code === "file_not_found";

/** Jedna správa po slovensky namiesto „Iba na čítanie“ a „File not found“. */
export function MissingFileNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="h-full overflow-auto" data-lawoss-missing-file="">
      <PanelEmptyState icon={<FileSearch />} title={t("lawoss.file_preview.missing_title")} description={t("lawoss.file_preview.missing_description")}>
        <Button variant="outline" size="sm" onClick={onRetry}>{t("workspace_files.try_again")}</Button>
      </PanelEmptyState>
    </div>
  );
}
