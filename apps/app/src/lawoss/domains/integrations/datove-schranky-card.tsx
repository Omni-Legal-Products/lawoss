/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";
import { Surface } from "@/react-app/design-system/surface";

import {
  dataBoxApi, dataBoxErrorKey, passwordHint, STATE_KEYS, type DataBoxErrorKey, type DataBoxRequest, type DataBoxView, type NewDataBox,
} from "./datove-schranky";
import { dataBoxNavDefault, setDataBoxNavPreference, useDataBoxNavPreference } from "./data-box-nav";
import { usePracticeJurisdiction } from "./use-practice-jurisdiction";

type Notice = "lawoss.datove_schranky.added" | "lawoss.datove_schranky.removed" | "lawoss.datove_schranky.password_updated";

const emptyForm: NewDataBox = { label: "", environment: "production", username: "", password: "" };

function PasswordHintLine({ box, locale, now }: { box: DataBoxView; locale: Language; now: Date }) {
  const hint = passwordHint(box, now);
  if (!hint) return null;
  const text = hint.key === "lawoss.datove_schranky.password_age_hint" ? t(hint.key, { lng: locale, days: hint.days })
    : hint.key === "lawoss.datove_schranky.password_expired_hint" ? t("lawoss.datove_schranky.password_expired_hint", locale)
    : t("lawoss.datove_schranky.password_rejected_hint", locale);
  return <Alert variant={box.credentialState === "ok" ? "default" : "destructive"}><AlertDescription>{text}</AlertDescription></Alert>;
}

function BoxRow({ box, locale, now, busy, onToggleSend, onRemove, onPassword }: {
  box: DataBoxView; locale: Language; now: Date; busy: boolean;
  onToggleSend: (allow: boolean) => void; onRemove: () => void; onPassword: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const needsPassword = passwordHint(box, now) !== null;
  return (
    <li className="space-y-3 rounded-[var(--lw-radius-xl)] border border-dls-border p-4" data-lawoss-data-box={box.ownDbId}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-dls-text">{box.label}</span>
            {box.environment === "test" && <span className="rounded-full border border-dls-border px-2 py-0.5 text-[11px] text-dls-secondary">{t("lawoss.datove_schranky.test_badge", locale)}</span>}
            <span role="status" className="text-xs text-dls-secondary">{t(STATE_KEYS[box.credentialState], locale)}</span>
          </div>
          <p className="mt-1 text-xs text-dls-secondary">{box.ownName ? `${box.ownName} · ` : ""}{t("lawoss.datove_schranky.box_id", { lng: locale, id: box.ownDbId })} · {box.username}</p>
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDisconnect(true)}>{t("lawoss.datove_schranky.remove", locale)}</Button>
      </div>
      {confirmDisconnect && <ConfirmModal open variant="danger" pending={busy}
        title={t("lawoss.datove_schranky.remove_title", { lng: locale, name: box.label, id: box.ownDbId })}
        message={t("lawoss.datove_schranky.remove_detail", locale)}
        confirmLabel={t("lawoss.datove_schranky.remove", locale)} cancelLabel={t("common.cancel", locale)}
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => { setConfirmDisconnect(false); onRemove(); }} />}
      <PasswordHintLine box={box} locale={locale} now={now} />
      {needsPassword && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); onPassword(password); setPassword(""); }}>
        <div className="min-w-48 flex-1 space-y-1.5">
          <Label htmlFor={`ds-password-${box.id}`}>{t("lawoss.datove_schranky.new_password", locale)}</Label>
          <Input id={`ds-password-${box.id}`} type="password" autoComplete="off" required disabled={busy} value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
        <Button type="submit" variant="outline" disabled={busy || password === ""}>{t("lawoss.datove_schranky.update_password", locale)}</Button>
      </form>}
      <div className="space-y-1">
        <Label htmlFor={`ds-send-${box.id}`} className="leading-normal">
          <Checkbox id={`ds-send-${box.id}`} checked={box.allowSend} disabled={busy} onCheckedChange={(checked) => onToggleSend(checked === true)} />
          {t("lawoss.datove_schranky.allow_send", locale)}
        </Label>
        <p className="pl-6 text-xs text-dls-secondary">{t("lawoss.datove_schranky.allow_send_hint", locale)}</p>
      </div>
    </li>
  );
}

export type DatoveSchrankyPanelProps = {
  locale: Language; now: Date; boxes: readonly DataBoxView[] | null; busy: boolean; available: boolean; productionAvailable: boolean;
  error: DataBoxErrorKey | "lawoss.datove_schranky.load_failed" | null; notice: Notice | null; restartHint: boolean;
  onAdd: (input: NewDataBox) => void; onToggleSend: (id: string, allow: boolean) => void;
  onRemove: (id: string) => void; onPassword: (id: string, password: string) => void;
  /** Pošta v ľavom paneli (opt-in pri SK, opt-out pri CZ); bez týchto hodnôt sa prepínač nezobrazí. */
  navShown?: boolean; onNavShown?: (shown: boolean) => void;
};

/** The whole panel from plain values, so it renders the same in the app and in a test. */
export function DatoveSchrankyPanel(props: DatoveSchrankyPanelProps) {
  const { locale, boxes, busy, available, productionAvailable } = props;
  const [form, setForm] = useState(emptyForm);
  const disabled = busy || !available;
  return (
    <Surface className="space-y-4 p-5" aria-label={t("lawoss.datove_schranky.title", locale)}>
      <div className="space-y-1">
        <h4 className="text-[15px] font-semibold text-dls-text">{t("lawoss.datove_schranky.title", locale)}</h4>
        <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.datove_schranky.description", locale)}</p>
        <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.datove_schranky.storage_hint", locale)}</p>
        <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.datove_schranky.delivery_hint", locale)}</p>
      </div>
      {props.onNavShown && <div className="flex items-start justify-between gap-4 rounded-lg border border-dls-border p-3" data-lawoss-data-box-nav-toggle="">
        <div className="space-y-0.5">
          <Label htmlFor="ds-nav-shown" className="text-sm font-medium text-dls-text">{t("lawoss.datove_schranky.nav_toggle", locale)}</Label>
          <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.datove_schranky.nav_hint", locale)}</p>
        </div>
        <Switch id="ds-nav-shown" checked={props.navShown === true} disabled={!available} onCheckedChange={(checked) => props.onNavShown?.(checked === true)} />
      </div>}
      {!available && <Alert><AlertDescription>{t("lawoss.datove_schranky.unavailable", locale)}</AlertDescription></Alert>}
      {props.error && <Alert variant="destructive"><AlertDescription>{t(props.error, locale)}</AlertDescription></Alert>}
      {props.notice && <p role="status" className="text-sm text-dls-secondary">{t(props.notice, locale)}{props.restartHint ? ` ${t("lawoss.datove_schranky.restart_hint", locale)}` : ""}</p>}
      {boxes?.length === 0 && <p className="text-sm text-dls-secondary">{t("lawoss.datove_schranky.empty", locale)}</p>}
      {boxes && boxes.length > 0 && <ul className="space-y-3">
        {boxes.map((box) => <BoxRow key={box.id} box={box} locale={locale} now={props.now} busy={disabled}
          onToggleSend={(allow) => props.onToggleSend(box.id, allow)} onRemove={() => props.onRemove(box.id)} onPassword={(password) => props.onPassword(box.id, password)} />)}
      </ul>}
      <form className="space-y-3 border-t border-dls-border pt-4" onSubmit={(event) => { event.preventDefault(); props.onAdd(productionAvailable ? form : { ...form, environment: "test" }); setForm((current) => ({ ...current, password: "" })); }}>
        <p className="text-sm font-medium text-dls-text">{t("lawoss.datove_schranky.add_title", locale)}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="ds-new-label">{t("lawoss.datove_schranky.label", locale)}</Label>
            <Input id="ds-new-label" autoComplete="off" required maxLength={80} disabled={disabled} placeholder={t("lawoss.datove_schranky.label_placeholder", locale)}
              value={form.label} onChange={(event) => setForm((current) => ({ ...current, label: event.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ds-new-username">{t("lawoss.datove_schranky.username", locale)}</Label>
            <Input id="ds-new-username" autoComplete="off" required maxLength={128} disabled={disabled}
              value={form.username} onChange={(event) => setForm((current) => ({ ...current, username: event.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ds-new-password">{t("lawoss.datove_schranky.password", locale)}</Label>
            <Input id="ds-new-password" type="password" autoComplete="off" required maxLength={256} disabled={disabled}
              value={form.password} onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))} />
          </div>
        </div>
        {productionAvailable ? <Label htmlFor="ds-new-test" className="leading-normal">
          <Checkbox id="ds-new-test" checked={form.environment === "test"} disabled={disabled}
            onCheckedChange={(checked) => setForm((current) => ({ ...current, environment: checked === true ? "test" : "production" }))} />
          {t("lawoss.datove_schranky.test_environment", locale)}
        </Label> : <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.datove_schranky.test_only", locale)}</p>}
        <div><Button type="submit" disabled={disabled}>{busy ? t("lawoss.datove_schranky.working", locale) : t("lawoss.datove_schranky.save_verify", locale)}</Button></div>
      </form>
    </Surface>
  );
}

/** Settings › Integrations: the connected data boxes of this installation, managed through the host's own server. */
export function DatoveSchrankyCard({ request }: { request: DataBoxRequest | null }) {
  const locale = useLocale();
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [productionAvailable, setProductionAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DatoveSchrankyPanelProps["error"]>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [restartHint, setRestartHint] = useState(false);
  const jurisdiction = usePracticeJurisdiction();
  const navPreference = useDataBoxNavPreference();
  const navShown = navPreference ? navPreference === "on" : dataBoxNavDefault({ jurisdiction, hasBox: (boxes ?? []).length > 0 });

  useEffect(() => {
    if (!request) return;
    let current = true;
    void dataBoxApi(request).load().then((loaded) => { if (current) { setBoxes(loaded.boxes); setProductionAvailable(loaded.productionAvailable); } }, () => { if (current) setError("lawoss.datove_schranky.load_failed"); });
    return () => { current = false; };
  }, [request]);

  const run = useCallback(async (action: (api: ReturnType<typeof dataBoxApi>) => Promise<Notice | null>) => {
    if (!request) return;
    setBusy(true); setError(null); setNotice(null); setRestartHint(false);
    try { setNotice(await action(dataBoxApi(request))); }
    catch (failure) { setError(dataBoxErrorKey(failure)); }
    finally { setBusy(false); }
  }, [request]);
  const replace = (box: DataBoxView) => setBoxes((current) => (current ?? []).map((item) => item.id === box.id ? box : item));

  return <DatoveSchrankyPanel locale={locale} now={new Date()} boxes={boxes} busy={busy} available={request !== null} productionAvailable={productionAvailable} error={error} notice={notice} restartHint={restartHint}
    navShown={navShown} onNavShown={(shown) => setDataBoxNavPreference(shown ? "on" : "off")}
    onAdd={(input) => void run(async (api) => {
      const added = await api.add(input);
      // The engine loads the data box tools only when a box exists, so the first one needs a restart.
      setRestartHint((boxes ?? []).length === 0);
      setBoxes((current) => [...(current ?? []), added]);
      return "lawoss.datove_schranky.added";
    })}
    onToggleSend={(id, allowSend) => void run(async (api) => { replace(await api.update(id, { allowSend })); return null; })}
    onPassword={(id, password) => void run(async (api) => { replace(await api.update(id, { password })); return "lawoss.datove_schranky.password_updated"; })}
    onRemove={(id) => void run(async (api) => { await api.remove(id); setBoxes((current) => (current ?? []).filter((box) => box.id !== id)); return "lawoss.datove_schranky.removed"; })} />;
}
