/** @jsxImportSource react */
/**
 * Detaily klienta nad Prehľadom klienta: údaje z jeho karty (`client.md`), stav overenia v registri, ručné doplnenie
 * a jediná hlavná akcia „Overiť v registri“ (pripraví vetu v chate; register volá asistent a kartu mení po schválení).
 * Test 15. 12. 2026: dôležité údaje (IČO, sídlo, kto koná) veľkým písmom, overenie ako krátky štítok s odkazmi
 * na registre; po overení je akcia nenápadná („Overiť znova“). Test 16. 12. 2026: nad údajmi je obchodné meno alebo meno
 * podľa registra (`legal_name`), nie len IČO; meno priečinka je titulok stránky.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ArrowUpRight, AtSign, IdCard, MapPin, Pencil, Plus, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { homeRoute } from "@/react-app/shell/workspace-routes";
import { requestHomePrefill } from "./home-prefill";
import { addressParts, IDENTITY_FIELDS, personParts, registryHint, registrySummary, validIdentityValue, writeClientIdentity, type ClientIdentity, type ClientType, type IdentityField } from "./client-identity";

type Text = (key: string, params?: Record<string, string | number>) => string;

const TYPE_KEY: Record<ClientType, string> = { po: "id_type_po", fo: "id_type_fo", "fo-podnikatel": "id_type_szco", iny: "id_type_other" };
const FIELD_KEY: Record<IdentityField, string> = { legal_name: "id_legal_name", ico: "id_number", address: "id_address", acts_by: "id_acts_by", contact: "id_contact" };
const EASE = [0.22, 1, 0.36, 1] as const;
const VERIFY_KEY = { sk: "id_verify_sk", cz: "id_verify_cz", other: "id_verify", unknown: "id_verify" } as const;

export function ClientIdentityView({ name, identity, card, client, workspaceId, text, locale }: {
  name: string; identity: ClientIdentity;
  /** Kde karta leží; bez nej (nenačítaná) sa dá len čítať. */
  card: { workspaceId: string; path: string } | null;
  client: Pick<LegalworkServerClient, "readWorkspaceFile" | "writeWorkspaceFile"> | null;
  workspaceId: string; text: Text;
  /** Jazyk pre krátky dátum overenia a spojenie mien registrov („ORSR a RPO“). */
  locale: string;
}) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Partial<Record<IdentityField, string>>>({});
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [copied, setCopied] = useState(false);
  const still = useReducedMotion() ?? false;
  const verified = identity.registry.verified;
  const day = identity.registry.retrievedAt?.slice(0, 10);
  const verify = () => {
    requestHomePrefill(text("id_verify_prompt", { name }));
    navigate(homeRoute(workspaceId));
  };
  const start = () => { setDraft({ ...identity.values }); setState("idle"); setEditing(true); };
  const invalid = IDENTITY_FIELDS.some((field) => !validIdentityValue(draft[field] ?? ""));
  const save = async () => {
    if (!card || !client || invalid) return;
    setState("saving");
    try {
      // Len polia, ktoré advokát naozaj zmenil: nedotknutý identifikátor sa neprepisuje a overenie neruší.
      const changed = IDENTITY_FIELDS.filter((field) => (draft[field] ?? "").trim() !== (identity.values[field] ?? ""));
      await writeClientIdentity(client, card.workspaceId, card.path, Object.fromEntries(changed.map((field) => [field, draft[field] ?? ""])));
      await queries.invalidateQueries({ queryKey: ["okf-overview"] });
      setEditing(false); setState("saved");
    } catch (failure) {
      console.warn("LAWOSS: client card was not saved", failure);
      setState("error");
    }
  };
  const summary = registrySummary(identity.registry.source);
  const sources = summary.names.length ? new Intl.ListFormat(locale, { type: "conjunction" }).format(summary.names) : identity.registry.source ?? "";
  const address = identity.values.address ? addressParts(identity.values.address) : null;
  const person = identity.values.acts_by ? personParts(identity.values.acts_by) : null;
  const copy = () => {
    const value = identity.values.ico;
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }, () => undefined);
  };
  // Pohyb ako na stránke Pamäť; pri obmedzenom pohybe je karta hneď v konečnom stave.
  const rise = (index: number) => still ? {} : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.55, ease: EASE, delay: 0.08 + index * 0.07 } };
  return <motion.section className="lw-klient-id" aria-label={text("id_title")} data-lawoss-client-identity={verified ? "verified" : "unverified"}
    {...(still ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.6, ease: EASE } })}>
    <div className="lw-klient-id-top">
      <p className="lw-klient-id-chips">
        {identity.type ? <span className="lw-dnes-pill" data-lawoss-client-type={identity.type}>{text(TYPE_KEY[identity.type])}</span> : null}
        {identity.country ? <span className="lw-dnes-pill">{identity.country}</span> : null}
        {verified
          ? <motion.span className="lw-klient-seal" data-lawoss-client-verified="" title={identity.registry.source}
              {...(still ? {} : { initial: { opacity: 0, scale: 0.92 }, animate: { opacity: 1, scale: 1 }, transition: { duration: 0.5, ease: EASE, delay: 0.3 } })}>
            <ShieldCheck aria-hidden size={15} />
            <span>{day ? text("id_verified_on", { source: sources, date: shortDay(day, locale) }) : text("id_verified", { source: sources })}</span>
            {summary.links.length ? <span className="lw-klient-seal-links">
              {summary.links.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}
                aria-label={text("id_open_source", { name: link.name })}>{link.name}<ArrowUpRight aria-hidden size={11} /></a>)}
            </span> : null}
          </motion.span>
          : <span className="lw-dnes-pill" data-tone="amber" title={identity.registry.note}>{text("id_unverified")}</span>}
      </p>
      <div className="lw-klient-id-actions">
        {card && client && !editing ? <button type="button" className="lw-klient-id-icon" onClick={start} data-lawoss-client-identity-edit="" aria-label={text("id_edit")} title={text("id_edit")}><Pencil aria-hidden size={14} /></button> : null}
        {!editing ? <button type="button" className={verified ? "lw-dnes-secondary lw-klient-id-again" : "lw-klient-id-verify"} onClick={verify} data-lawoss-client-identity-verify="">
          {verified ? <><RefreshCw aria-hidden size={13} />{text("id_verify_again")}</> : text(VERIFY_KEY[registryHint(identity)])}</button> : null}
      </div>
    </div>
    {editing ? <dl className="lw-klient-id-grid">
      {IDENTITY_FIELDS.map((field) => <div key={field} data-field={field}>
        <dt>{text(FIELD_KEY[field])}</dt>
        <dd><input value={draft[field] ?? ""} maxLength={300} aria-label={text(FIELD_KEY[field])} aria-invalid={!validIdentityValue(draft[field] ?? "") || undefined}
          onChange={(event) => setDraft((current) => ({ ...current, [field]: event.target.value }))} /></dd>
      </div>)}
    </dl> : <>
    <motion.div className="lw-klient-id-name" data-lawoss-client-legal-name={identity.values.legal_name ? "" : "missing"} {...rise(0)}>
      <span>{text(identity.type === "po" || identity.type === "fo-podnikatel" || (!identity.type && identity.values.ico) ? "id_legal_name_po" : "id_legal_name")}</span>
      {identity.values.legal_name ? <h2 title={identity.values.legal_name}>{identity.values.legal_name}</h2>
        : <p className="lw-klient-id-empty">{verified ? text("id_legal_name_missing") : text("id_missing")}</p>}
    </motion.div>
    <dl className="lw-klient-id-facts">
      <motion.div data-field="ico" {...rise(1)}>
        <dt><IdCard aria-hidden size={14} />{text(identity.type === "po" ? "id_number_po" : FIELD_KEY.ico)}</dt>
        {identity.values.ico ? <dd>
          <button type="button" className="lw-klient-id-num" onClick={copy} title={text("id_copy")} data-lawoss-client-identity-copy="">{identity.values.ico}</button>
          <small aria-live="polite">{copied ? text("id_copied") : text("id_copy")}</small>
        </dd> : <dd className="lw-klient-id-empty">{text("id_missing")}</dd>}
      </motion.div>
      <motion.div data-field="address" {...rise(2)}>
        <dt><MapPin aria-hidden size={14} />{text(FIELD_KEY.address)}</dt>
        {address ? <dd><b title={identity.values.address}>{address.primary}</b>{address.secondary ? <small>{address.secondary}</small> : null}</dd>
          : <dd className="lw-klient-id-empty">{text("id_missing")}</dd>}
      </motion.div>
      <motion.div data-field="acts_by" {...rise(3)}>
        <dt><UserRound aria-hidden size={14} />{text(FIELD_KEY.acts_by)}</dt>
        {person ? <dd className="lw-klient-id-person" title={identity.values.acts_by}>
          <span className="lw-klient-id-avatar" aria-hidden>{person.initials}</span>
          <span><b>{person.name}{person.more ? <em> +{person.more}</em> : null}</b>{person.role ? <small>{person.role}</small> : null}</span>
        </dd> : <dd className="lw-klient-id-empty">{text("id_missing")}</dd>}
      </motion.div>
      <motion.div data-field="contact" {...rise(4)}>
        <dt><AtSign aria-hidden size={14} />{text(FIELD_KEY.contact)}</dt>
        {identity.values.contact ? <dd><span className="lw-klient-id-contact">{identity.values.contact}</span></dd>
          : <dd>{card && client ? <button type="button" className="lw-klient-id-add" onClick={start}><Plus aria-hidden size={13} />{text("id_add")}</button> : <span className="lw-klient-id-empty">{text("id_missing")}</span>}</dd>}
      </motion.div>
    </dl></>}
    {editing ? <div className="lw-klient-id-edit">
      <button type="button" className="lw-klient-id-verify" disabled={state === "saving" || invalid} onClick={() => void save()}>{text("id_save")}</button>
      <button type="button" className="lw-dnes-secondary" disabled={state === "saving"} onClick={() => setEditing(false)}>{text("id_cancel")}</button>
      <span className="lw-klient-id-note">{text("id_edit_note")}</span>
    </div> : null}
    {state === "error" ? <p className="lw-status err" role="alert">{text("id_error")}</p> : null}
    {state === "saved" ? <p className="lw-status ok" role="status">{text("id_saved")}</p> : null}
  </motion.section>;
}

/** Krátky dátum overenia („15. 12.“); iný rok než letošný sa dopíše. */
function shortDay(iso: string, locale: string): string {
  const year = iso.slice(0, 4) !== new Date().toISOString().slice(0, 4);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", timeZone: "UTC", ...(year ? { year: "numeric" } : {}) }).format(new Date(`${iso}T00:00:00Z`));
}
