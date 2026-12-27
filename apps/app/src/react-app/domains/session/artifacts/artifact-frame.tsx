import { createContext, use, useState, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PanelHeader } from "@/react-app/design-system/panel-chrome";
import { t } from "@/i18n";
import { ExpandedDocumentBar } from "./expanded-document-bar";
import { createPortal } from "react-dom";
import { DocumentAutosaveSwitch, DocumentMoreActions, useDocumentActionsTarget, type DocumentAction, type DocumentAutosave } from "@/lawoss/domains/artifacts/document-actions"; // 🟡 LAWOSS

export const ArtifactOriginContext = createContext<ReactNode>(null);

export function ArtifactFrame({ title, icon, meta, actions, autosave, more = [], close, expandable, renderHeader, children }: {
  title: string;
  icon?: ReactNode;
  meta?: ReactNode;
  actions: ReactNode;
  /** 🟡 LAWOSS: v riadku kariet sú v ponuke; zavretie tam má karta. */
  more?: readonly DocumentAction[];
  autosave?: DocumentAutosave;
  close?: ReactNode;
  expandable: boolean;
  renderHeader?: (expanded: boolean, toggle: () => void) => ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const origin = use(ArtifactOriginContext);
  const target = useDocumentActionsTarget(); // 🟡 LAWOSS
  const docked = expanded || renderHeader ? null : target;
  const expandLabel = expanded ? t("artifact.restore_panel") : t("artifact.expand_document");
  const expandButton = expandable && (
    <Tooltip>
      <TooltipTrigger render={(
        <Button variant="ghost" size="icon-sm" onClick={() => setExpanded(!expanded)} aria-label={expandLabel}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      )} />
      <TooltipContent>{expandLabel}</TooltipContent>
    </Tooltip>
  );
  return (
    <div
      data-artifact-expanded={expanded}
      onKeyDown={(event) => {
        if (!expanded || event.defaultPrevented || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }}
      className={expanded
        ? "fixed inset-0 z-40 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background mac:top-11 windows:top-(--lw-window-bar-height)"
        : "flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"}
    >
      {expanded && <ExpandedDocumentBar label={t("artifact.exit_fullscreen")} onRestore={() => setExpanded(false)} />}
      {origin}
      {renderHeader ? renderHeader(expanded, () => setExpanded(value => !value))
        : docked ? createPortal(<div className="flex items-center gap-0.5" data-lawoss-document-actions="">
          {meta ? <span className="me-1.5 shrink-0 text-[11px] tabular-nums text-muted-foreground">{meta}</span> : null}
          {actions}{expandButton}<DocumentMoreActions items={more} autosave={autosave} docked />
        </div>, docked)
        : <PanelHeader wrapActions title={title} icon={icon} meta={meta}>
          <DocumentAutosaveSwitch autosave={autosave} />{actions}<DocumentMoreActions items={more} docked={false} />{close}{expandButton}
        </PanelHeader>}
      {children}
    </div>
  );
}
