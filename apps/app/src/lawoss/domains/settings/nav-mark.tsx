/** @jsxImportSource react */
import { motion } from "motion/react";
import "./overview.css";

/** Zlatá čiarka aktívnej karty v bočnom paneli Nastavení; pri zmene karty sa k nej presunie (Lite má svoju glazúru). */
export function SettingsNavMark() {
  return <motion.span aria-hidden layoutId="lw-settings-nav-mark" className="lw-set-nav-mark" transition={{ type: "spring", stiffness: 520, damping: 40 }} />;
}
