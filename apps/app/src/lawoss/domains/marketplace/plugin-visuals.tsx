/** @jsxImportSource react */
import {
  BadgeCheck, Ban, BookOpen, Bot, Building, Building2, Calculator, Clock, Cloud, FileSignature, FileSpreadsheet, FolderTree,
  Gavel, Globe, Landmark, Map as MapIcon, Newspaper, Puzzle, Receipt, Scale, Server, ShoppingBag, Users, type LucideIcon,
} from "lucide-react";

import { resolveBrandIconSrc } from "@/react-app/design-system/extension-icon-src";

import type { MarketplaceEntry } from "./catalog";

/** Ikona doplnku podľa id v katalógu; neznámy doplnok dostane dielik skladačky. */
const ICONS: Record<string, LucideIcon> = {
  okf: FolderTree, "oz-2027-prechod": BookOpen, slovlex: Scale, orsr: Building2, judikaty: Gavel, kalkulacky: Calculator,
  ruz: FileSpreadsheet, rpo: Building, crz: FileSignature, ov: Newspaper, rpvs: Users, ru: Landmark, disq: Ban,
  "fs-opendata-mcp": Receipt, uvo: ShoppingBag, "kataster-sk": MapIcon, "cz-agents": Bot, "eurlex-celex": Globe, zrsr: BadgeCheck,
  esbirka: Scale, "judikatura-cz": Gavel, "lhuty-kalkulacky-cz": Clock, "katastr-cz": MapIcon, "lawoss-remote-skills": Cloud,
  "lawoss-selfhost": Server,
};

/** Farba dlaždice podľa jurisdikcie: SK modrá, CZ červeno-modrá, EÚ a všeobecné modro-zlatá. */
function tone(entry: Pick<MarketplaceEntry, "id" | "jurisdictions">): string {
  if (entry.id === "okf") return "from-[#c9a24a] to-[#7a5a1c]";
  const [first] = entry.jurisdictions;
  if (entry.jurisdictions.length === 1 && first === "SK") return "from-[#2563eb] to-[#172554]";
  if (entry.jurisdictions.length === 1 && first === "CZ") return "from-[#dc2626] to-[#1e3a8a]";
  return "from-[#1e40af] to-[#a16207]";
}

/** Dlaždica s ikonou doplnku (dekoratívna, názov nesie text vedľa). */
export function PluginIcon({ entry, size = "md" }: { entry: Pick<MarketplaceEntry, "id" | "jurisdictions">; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-14 rounded-2xl [&>svg]:size-7 [&>img]:size-8" : "size-10 rounded-xl [&>svg]:size-5 [&>img]:size-6";
  if (entry.id === "google-workspace-gog") {
    return <span aria-hidden className={`grid shrink-0 place-items-center border border-dls-border bg-background ${box}`}>
      <img alt="" src={resolveBrandIconSrc(undefined, "google")} />
    </span>;
  }
  const Icon = ICONS[entry.id] ?? Puzzle;
  return <span aria-hidden data-lawoss-plugin-icon={entry.id}
    className={`grid shrink-0 place-items-center bg-gradient-to-br text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ${tone(entry)} ${box}`}>
    <Icon />
  </span>;
}
