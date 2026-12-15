/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";
import { Surface } from "@/react-app/design-system/surface";

import { ChromeExtensionCard } from "./chrome-extension-card";
import { mailboxApi, mailboxErrorKey, type MailboxErrorKey, type MailboxRequest, type MailboxView, type NewMailbox } from "./slovensko-sk";

type Notice = "lawoss.slovensko_sk.added" | "lawoss.slovensko_sk.removed";
type Form = { label: string; environment: "fix" | "prod"; gatewayUrl: string; sub: string; obo: string; privateKeyPem: string };
const emptyForm: Form = { label: "", environment: "fix", gatewayUrl: "", sub: "", obo: "", privateKeyPem: "" };

/** The submitted value: an empty obo is absent, and alpha builds only ever send FIX. */
export const newMailbox = (form: Form, productionAvailable: boolean): NewMailbox => ({
  label: form.label.trim(), environment: productionAvailable ? form.environment : "fix", gatewayUrl: form.gatewayUrl.trim(), sub: form.sub.trim(),
  ...(form.obo.trim() ? { obo: form.obo.trim() } : {}), privateKeyPem: form.privateKeyPem.trim(),
});

function MailboxRow({ mailbox, locale, busy, onRemove }: { mailbox: MailboxView; locale: Language; busy: boolean; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <li className="space-y-1 rounded-[var(--lw-radius-xl)] border border-dls-border p-4" data-lawoss-slovensko-sk={mailbox.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-dls-text">{mailbox.label}</span>
            {mailbox.environment === "fix" && <span className="rounded-full border border-dls-border px-2 py-0.5 text-[11px] text-dls-secondary">{t("lawoss.slovensko_sk.fix_badge", locale)}</span>}
            <span role="status" className="text-xs text-dls-secondary">{t(mailbox.credentialState === "ok" ? "lawoss.slovensko_sk.state_ok" : "lawoss.slovensko_sk.state_rejected", locale)}</span>
          </div>
          <p className="mt-1 break-all text-xs text-dls-secondary">{mailbox.gatewayUrl} · {mailbox.sub}{mailbox.obo ? ` · ${mailbox.obo}` : ""}</p>
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(true)}>{t("lawoss.slovensko_sk.remove", locale)}</Button>
      </div>
      {confirm && <ConfirmModal open variant="danger" pending={busy}
        title={t("lawoss.slovensko_sk.remove_title", { lng: locale, name: mailbox.label })}
        message={t("lawoss.slovensko_sk.remove_detail", locale)}
        confirmLabel={t("lawoss.slovensko_sk.remove", locale)} cancelLabel={t("common.cancel", locale)}
        onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); onRemove(); }} />}
    </li>
  );
}

export type SlovenskoSkPanelProps = {
  locale: Language; mailboxes: readonly MailboxView[] | null; busy: boolean; available: boolean; productionAvailable: boolean;
  error: MailboxErrorKey | "lawoss.slovensko_sk.load_failed" | null; notice: Notice | null;
  onAdd: (input: NewMailbox) => void; onRemove: (id: string) => void;
};

/** The whole panel from plain values, so it renders the same in the app and in a test. */
export function SlovenskoSkPanel(props: SlovenskoSkPanelProps) {
  const { locale, mailboxes, busy, available, productionAvailable } = props;
  const [form, setForm] = useState(emptyForm);
  const disabled = busy || !available;
  const field = (key: keyof Form) => (event: { target: { value: string } }) => setForm(current => ({ ...current, [key]: event.target.value }));
  return (
    <Surface className="space-y-4 p-5" aria-label={t("lawoss.slovensko_sk.title", locale)}>
      <div className="space-y-1">
        <h4 className="text-[15px] font-semibold text-dls-text">{t("lawoss.slovensko_sk.title", locale)}</h4>
        {(["description", "gateway_hint", "storage_hint", "delivery_hint"] as const).map(key =>
          <p key={key} className="text-xs leading-relaxed text-dls-secondary">{t(`lawoss.slovensko_sk.${key}`, locale)}</p>)}
      </div>
      {!available && <Alert><AlertDescription>{t("lawoss.slovensko_sk.unavailable", locale)}</AlertDescription></Alert>}
      {!productionAvailable && available && <Alert><AlertDescription>{t("lawoss.slovensko_sk.fix_only", locale)}</AlertDescription></Alert>}
      {props.error && <Alert variant="destructive"><AlertDescription>{t(props.error, locale)}</AlertDescription></Alert>}
      {props.notice && <p role="status" className="text-sm text-dls-secondary">{t(props.notice, locale)}</p>}
      {mailboxes?.length === 0 && <p className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.empty", locale)}</p>}
      {mailboxes && mailboxes.length > 0 && <ul className="space-y-3">
        {mailboxes.map(mailbox => <MailboxRow key={mailbox.id} mailbox={mailbox} locale={locale} busy={disabled} onRemove={() => props.onRemove(mailbox.id)} />)}
      </ul>}
      <form className="space-y-3 border-t border-dls-border pt-4"
        onSubmit={event => { event.preventDefault(); props.onAdd(newMailbox(form, productionAvailable)); setForm(current => ({ ...current, privateKeyPem: "" })); }}>
        <p className="text-sm font-medium text-dls-text">{t("lawoss.slovensko_sk.add_title", locale)}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="upvs-label">{t("lawoss.slovensko_sk.label", locale)}</Label>
            <Input id="upvs-label" autoComplete="off" required maxLength={80} disabled={disabled} placeholder={t("lawoss.slovensko_sk.label_placeholder", locale)} value={form.label} onChange={field("label")} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("lawoss.slovensko_sk.environment", locale)}</Label>
            <div className="flex gap-2" role="group">
              <Button type="button" size="sm" variant={form.environment === "fix" ? "default" : "outline"} aria-pressed={form.environment === "fix"} disabled={disabled}
                onClick={() => setForm(current => ({ ...current, environment: "fix" }))}>{t("lawoss.slovensko_sk.environment_fix", locale)}</Button>
              {productionAvailable && <Button type="button" size="sm" variant={form.environment === "prod" ? "default" : "outline"} aria-pressed={form.environment === "prod"} disabled={disabled}
                onClick={() => setForm(current => ({ ...current, environment: "prod" }))}>{t("lawoss.slovensko_sk.environment_prod", locale)}</Button>}
            </div>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="upvs-url">{t("lawoss.slovensko_sk.gateway_url", locale)}</Label>
            <Input id="upvs-url" type="url" inputMode="url" autoComplete="off" required maxLength={500} disabled={disabled} placeholder="https://" value={form.gatewayUrl} onChange={field("gatewayUrl")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="upvs-sub">{t("lawoss.slovensko_sk.sub", locale)}</Label>
            <Input id="upvs-sub" autoComplete="off" required maxLength={256} disabled={disabled} placeholder="ico://sk/…" value={form.sub} onChange={field("sub")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="upvs-obo">{t("lawoss.slovensko_sk.obo", locale)}</Label>
            <Input id="upvs-obo" autoComplete="off" maxLength={36} disabled={disabled} value={form.obo} onChange={field("obo")} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="upvs-key">{t("lawoss.slovensko_sk.private_key", locale)}</Label>
            <Textarea id="upvs-key" autoComplete="off" spellCheck={false} required rows={4} maxLength={16384} disabled={disabled} className="font-mono text-xs"
              placeholder="-----BEGIN PRIVATE KEY-----" value={form.privateKeyPem} onChange={field("privateKeyPem")} />
          </div>
        </div>
        <Button type="submit" disabled={disabled}>{t("lawoss.slovensko_sk.add", locale)}</Button>
      </form>
    </Surface>
  );
}

/** Settings › Integrations card; `request` is null outside the desktop app (no host token). */
export function SlovenskoSkCard({ request }: { request: MailboxRequest | null }) {
  const locale = useLocale();
  const [mailboxes, setMailboxes] = useState<MailboxView[] | null>(null);
  const [productionAvailable, setProductionAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SlovenskoSkPanelProps["error"]>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    let current = true;
    if (!request) return;
    void mailboxApi(request).load().then(loaded => { if (current) { setMailboxes(loaded.mailboxes); setProductionAvailable(loaded.productionAvailable); } },
      () => { if (current) setError("lawoss.slovensko_sk.load_failed"); });
    return () => { current = false; };
  }, [request]);
  const run = useCallback(async (action: (api: ReturnType<typeof mailboxApi>) => Promise<Notice>) => {
    if (!request) return;
    setBusy(true); setError(null); setNotice(null);
    try { setNotice(await action(mailboxApi(request))); setMailboxes((await mailboxApi(request).load()).mailboxes); }
    catch (failure) { setError(mailboxErrorKey(failure)); }
    finally { setBusy(false); }
  }, [request]);
  return <>
    <SlovenskoSkPanel locale={locale} mailboxes={mailboxes} busy={busy} available={request !== null} productionAvailable={productionAvailable} error={error} notice={notice}
      onAdd={input => void run(async api => { await api.add(input); return "lawoss.slovensko_sk.added"; })}
      onRemove={id => void run(async api => { await api.remove(id); return "lawoss.slovensko_sk.removed"; })} />
    <ChromeExtensionCard />
  </>;
}
