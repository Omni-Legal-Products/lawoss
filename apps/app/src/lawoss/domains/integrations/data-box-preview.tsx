import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { PdfPreview, PlainText } from "@/react-app/domains/session/artifacts/preview";
import { previewKind } from "./data-box-message";

/**
 * One file shown in place of a form or a message: PDF through the app's own PDF view, images and plain text inline,
 * other formats say they cannot be shown. `load` reads the bytes; the blob URL is revoked when the view goes away.
 */
export function FilePreviewPanel({ name, heading, load, close, inline = false }: {
  name: string; heading: string; load: () => Promise<{ data: ArrayBuffer }>; close: () => void; inline?: boolean;
}) {
  const locale = useLocale();
  const { kind, type } = previewKind(name);
  const [state, setState] = useState<{ phase: "loading" } | { phase: "failed" } | { phase: "ready"; url: string; text: string | null }>({ phase: "loading" });
  useEffect(() => {
    if (kind === "none") return;
    let current = true, url: string | null = null;
    setState({ phase: "loading" });
    load().then((file) => {
      if (!current) return;
      if (kind === "text") { setState({ phase: "ready", url: "", text: new TextDecoder().decode(file.data) }); return; }
      url = URL.createObjectURL(new Blob([file.data], { type }));
      setState({ phase: "ready", url, text: null });
    }, () => { if (current) setState({ phase: "failed" }); });
    return () => { current = false; if (url) URL.revokeObjectURL(url); };
  }, [load, kind, type]);
  return (
    <section className={inline ? "grid content-start gap-2 rounded-[var(--lw-radius-xl)] border p-3" : "grid gap-2"} data-lawoss-data-box-preview>
      <div className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 break-all font-medium">{heading} · {name}</h3>
        <Button type="button" size="sm" variant="outline" onClick={close}>
          <ChevronLeft aria-hidden />
          {t(inline ? "lawoss.datove_schranky.mail_close" : "lawoss.datove_schranky.preview_back", locale)}
        </Button>
      </div>
      <div className={inline ? "h-[72dvh] overflow-hidden rounded-md border bg-background" : "h-[60dvh] overflow-hidden rounded-md border bg-background"}>
        {kind === "none" ? <p className="p-4">{t("lawoss.datove_schranky.preview_unavailable", locale)}</p>
          : state.phase !== "ready" ? (
            <p role={state.phase === "failed" ? "alert" : "status"} className="p-4">
              {t(state.phase === "failed" ? "lawoss.datove_schranky.preview_failed" : "lawoss.datove_schranky.preview_loading", locale)}
            </p>
          ) : kind === "pdf" ? <PdfPreview url={state.url} title={name} />
          : kind === "text" ? <PlainText content={state.text ?? ""} />
          : <img src={state.url} alt={name} className="h-full w-full object-contain" />}
      </div>
    </section>
  );
}

/** Hands the bytes to the browser's save dialog under the given name. */
export function saveBytes(data: ArrayBuffer, name: string, type: string | null) {
  const url = URL.createObjectURL(new Blob([data], { type: type ?? "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
