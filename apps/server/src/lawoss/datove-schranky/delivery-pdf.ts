/**
 * Vektorový generátor A4 PDF doručenky datové zprávy (`DOD_<dmID>.pdf`).
 * Používá vestavěný `@napi-rs/canvas` PDF backend a přibalená TrueType písma Liberation Sans s plnou českou diakritikou.
 */
import type { PDFDocument } from "@napi-rs/canvas";
import { nativeCanvas, pdfAsset } from "../../document-preparation/lazy-assets.js";
import type { Direction, MessageEnvelope, MessageHash, ParsedZfo } from "./isds-runtime.js";

type DrawCtx = ReturnType<PDFDocument["beginPage"]>;

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 42;
const CONTENT_W = PAGE_WIDTH - MARGIN_X * 2;
const MARGIN_TOP = 32;
const MAX_BODY_Y = 780;
const FOOTER_RULE_Y = 794;

const REGULAR_FAMILY = "LawossReceiptSans";
const BOLD_FAMILY = "LawossReceiptSansBold";

const COLOR = {
  ink: "#0F172A",
  body: "#1E293B",
  secondary: "#475569",
  muted: "#64748B",
  accent: "#1E3A5F",
  cardBg: "#F8FAFC",
  zebraBg: "#F8FAFC",
  tableHeadBg: "#EEF2F6",
  border: "#CBD5E1",
  rowRule: "#E2E8F0",
  okBg: "#ECFDF5",
  okBorder: "#86EFAC",
  okText: "#166534",
  warnBg: "#FEF2F2",
  warnBorder: "#FCA5A5",
  warnText: "#991B1B",
  infoBg: "#EFF6FF",
  infoBorder: "#BFDBFE",
  infoText: "#1E40AF",
} as const;

let fontsReady: Promise<void> | undefined;
function ensureFonts(): Promise<void> {
  return (fontsReady ??= (async () => {
    const [{ GlobalFonts }, regular, bold] = await Promise.all([
      nativeCanvas(),
      pdfAsset("standard_fonts/LiberationSans-Regular.ttf"),
      pdfAsset("standard_fonts/LiberationSans-Bold.ttf"),
    ]);
    GlobalFonts.register(Buffer.from(regular), REGULAR_FAMILY);
    GlobalFonts.register(Buffer.from(bold), BOLD_FAMILY);
  })());
}

function fontSpec(size: number, bold = false): string {
  return `${bold ? "bold " : ""}${size}px "${bold ? BOLD_FAMILY : REGULAR_FAMILY}", sans-serif`;
}

function roundedRect(ctx: DrawCtx, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapText(ctx: DrawCtx, text: string, maxWidth: number): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  const out: string[] = [];
  for (const paragraph of normalized.split("\n")) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        out.push(current);
        current = "";
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
        continue;
      }
      // Hard-split unbroken strings (base64 hashes, long IDs, URLs) so nothing crosses the margin.
      let chunk = "";
      for (const char of word) {
        const next = chunk + char;
        if (ctx.measureText(next).width > maxWidth && chunk) {
          out.push(chunk);
          chunk = char;
        } else {
          chunk = next;
        }
      }
      current = chunk;
    }
    if (current) out.push(current);
  }
  return out;
}

function formatDateTime(value: string | Date | null): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "—";
  const parts = new Intl.DateTimeFormat("cs-CZ", {
    timeZone: "Europe/Prague",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "00";
  const hour = part("hour") === "24" ? "00" : part("hour");
  return `${part("day")}. ${part("month")}. ${part("year")} ${hour}:${part("minute")}:${part("second")}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace(".", ",")} MB`;
}

function legalTitleText(title: MessageEnvelope["legalTitle"]): string | null {
  if (!title) return null;
  const parts = [
    title.sect ? `§ ${title.sect}` : null,
    title.par ? `odst. ${title.par}` : null,
    title.point ? `písm. ${title.point})` : null,
    title.law && title.year ? `zák. č. ${title.law}/${title.year} Sb.` : title.law ? `předpis ${title.law}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}

function messageTypeText(code: string | null): string | null {
  if (!code) return null;
  if (code === "V") return "Běžná datová zpráva (V)";
  if (code === "I") return "Iniciující poštovní datová zpráva (I)";
  if (code === "K") return "Poštovní odpověď (K)";
  if (code === "O") return "Odpověď z poštovní schránky (O)";
  return code;
}

function metaTypeText(metaType: string | null): string {
  if (metaType === "main") return "Hlavní písemnost";
  if (metaType === "enclosure") return "Příloha";
  if (metaType === "signature") return "Podpis";
  if (metaType === "meta") return "Metadata";
  return metaType ?? "Příloha";
}

function mergeEnvelope(primary: MessageEnvelope, fallback?: MessageEnvelope | null): MessageEnvelope {
  if (!fallback) return primary;
  return {
    id: primary.id ?? fallback.id,
    senderName: primary.senderName ?? fallback.senderName,
    senderBoxId: primary.senderBoxId ?? fallback.senderBoxId,
    senderAddress: primary.senderAddress ?? fallback.senderAddress,
    recipientName: primary.recipientName ?? fallback.recipientName,
    recipientBoxId: primary.recipientBoxId ?? fallback.recipientBoxId,
    recipientAddress: primary.recipientAddress ?? fallback.recipientAddress,
    annotation: primary.annotation ?? fallback.annotation,
    senderRefNumber: primary.senderRefNumber ?? fallback.senderRefNumber,
    recipientRefNumber: primary.recipientRefNumber ?? fallback.recipientRefNumber,
    senderIdent: primary.senderIdent ?? fallback.senderIdent,
    recipientIdent: primary.recipientIdent ?? fallback.recipientIdent,
    deliveryTime: primary.deliveryTime ?? fallback.deliveryTime,
    acceptanceTime: primary.acceptanceTime ?? fallback.acceptanceTime,
    status: primary.status ?? fallback.status,
    statusText: primary.statusText ?? fallback.statusText,
    largeVolume: primary.largeVolume || fallback.largeVolume,
    messageType: primary.messageType ?? fallback.messageType,
    senderType: primary.senderType ?? fallback.senderType,
    ambiguousRecipient: primary.ambiguousRecipient ?? fallback.ambiguousRecipient,
    senderOrgUnit: primary.senderOrgUnit ?? fallback.senderOrgUnit,
    recipientOrgUnit: primary.recipientOrgUnit ?? fallback.recipientOrgUnit,
    toHands: primary.toHands ?? fallback.toHands,
    personalDelivery: primary.personalDelivery ?? fallback.personalDelivery,
    allowSubstDelivery: primary.allowSubstDelivery ?? fallback.allowSubstDelivery,
    legalTitle: primary.legalTitle ?? fallback.legalTitle,
    attachmentSizeKb: primary.attachmentSizeKb ?? fallback.attachmentSizeKb,
  };
}

function statusPalette(status: number | null) {
  if (status === 3 || status === 8) return { bg: COLOR.warnBg, border: COLOR.warnBorder, text: COLOR.warnText };
  if (status === 5 || status === 6 || status === 7) return { bg: COLOR.okBg, border: COLOR.okBorder, text: COLOR.okText };
  return { bg: COLOR.infoBg, border: COLOR.infoBorder, text: COLOR.infoText };
}

type StyledLine = { text: string; size: number; bold: boolean; color: string; leading: number };

function partyCardLines(ctx: DrawCtx, opts: {
  name: string | null;
  boxId: string | null;
  address: string | null;
  orgUnit: string | null;
  toHands?: string | null;
}, maxWidth: number): StyledLine[] {
  const lines: StyledLine[] = [];
  ctx.font = fontSpec(10, true);
  for (const part of wrapText(ctx, opts.name || "Neuvedeno", maxWidth)) {
    lines.push({ text: part, size: 10, bold: true, color: COLOR.ink, leading: 13.5 });
  }
  ctx.font = fontSpec(8.5, true);
  lines.push({
    text: `ID schránky: ${opts.boxId ?? "—"}`,
    size: 8.5,
    bold: true,
    color: COLOR.accent,
    leading: 13,
  });
  if (opts.address) {
    ctx.font = fontSpec(8.5, false);
    for (const part of wrapText(ctx, opts.address, maxWidth)) {
      lines.push({ text: part, size: 8.5, bold: false, color: COLOR.secondary, leading: 12 });
    }
  }
  if (opts.orgUnit) {
    ctx.font = fontSpec(8, false);
    for (const part of wrapText(ctx, `Org. složka: ${opts.orgUnit}`, maxWidth)) {
      lines.push({ text: part, size: 8, bold: false, color: COLOR.muted, leading: 11.5 });
    }
  }
  if (opts.toHands) {
    ctx.font = fontSpec(8, false);
    for (const part of wrapText(ctx, `K rukám: ${opts.toHands}`, maxWidth)) {
      lines.push({ text: part, size: 8, bold: false, color: COLOR.muted, leading: 11.5 });
    }
  }
  return lines;
}

type RenderPlan = {
  direction: Direction;
  envelope: MessageEnvelope;
  events: ParsedZfo["events"];
  files: ParsedZfo["files"];
  hash: MessageHash | null;
  hasTimestamp: boolean;
  generatedAt: Date;
};

function renderPages(
  plan: RenderPlan,
  measureCtx: DrawCtx,
  hooks: {
    beginPage: (pageNumber: number) => DrawCtx;
    endPage: () => void;
    totalPages: number;
  },
): number {
  const { direction, envelope, events, files, hash, hasTimestamp, generatedAt } = plan;
  const dmId = envelope.id ?? "—";
  const dirLabel = direction === "received" ? "Přijatá datová zpráva" : "Odeslaná datová zpráva";
  const generatedLabel = formatDateTime(generatedAt);

  let pageNo = 0;
  let ctx!: DrawCtx;
  let y = MARGIN_TOP;

  const drawFooter = (currentCtx: DrawCtx, currentPage: number) => {
    currentCtx.strokeStyle = COLOR.border;
    currentCtx.lineWidth = 0.75;
    currentCtx.beginPath();
    currentCtx.moveTo(MARGIN_X, FOOTER_RULE_Y);
    currentCtx.lineTo(MARGIN_X + CONTENT_W, FOOTER_RULE_Y);
    currentCtx.stroke();

    currentCtx.textBaseline = "alphabetic";
    currentCtx.textAlign = "left";
    currentCtx.fillStyle = COLOR.secondary;
    currentCtx.font = fontSpec(7.5, true);
    currentCtx.fillText(`Čitelný opis doručenky datové zprávy ISDS · ID ${dmId}`, MARGIN_X, FOOTER_RULE_Y + 12);

    currentCtx.fillStyle = COLOR.muted;
    currentCtx.font = fontSpec(7, false);
    currentCtx.fillText(
      `Originální elektronický podpis a časové razítko nese soubor DOD_${dmId}.zfo.`,
      MARGIN_X,
      FOOTER_RULE_Y + 23,
    );

    currentCtx.textAlign = "right";
    currentCtx.fillStyle = COLOR.secondary;
    currentCtx.font = fontSpec(7.5, true);
    currentCtx.fillText(`Strana ${currentPage} / ${hooks.totalPages}`, MARGIN_X + CONTENT_W, FOOTER_RULE_Y + 12);

    currentCtx.fillStyle = COLOR.muted;
    currentCtx.font = fontSpec(7, false);
    currentCtx.fillText(`Vytvořeno: ${generatedLabel}`, MARGIN_X + CONTENT_W, FOOTER_RULE_Y + 23);
    currentCtx.textAlign = "left";
  };

  const startPage = (continuation: boolean) => {
    if (pageNo > 0) {
      drawFooter(ctx, pageNo);
      hooks.endPage();
    }
    pageNo += 1;
    ctx = hooks.beginPage(pageNo);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    if (!continuation) {
      y = MARGIN_TOP;
      return;
    }
    ctx.fillStyle = COLOR.secondary;
    ctx.font = fontSpec(8.5, true);
    ctx.fillText(`DORUČENKA DATOVÉ ZPRÁVY · ID ${dmId} (pokračování)`, MARGIN_X, MARGIN_TOP + 10);
    ctx.strokeStyle = COLOR.border;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, MARGIN_TOP + 17);
    ctx.lineTo(MARGIN_X + CONTENT_W, MARGIN_TOP + 17);
    ctx.stroke();
    y = MARGIN_TOP + 30;
  };

  const ensureSpace = (needed: number, onBreak?: () => void) => {
    if (y + needed <= MAX_BODY_Y) return false;
    startPage(true);
    onBreak?.();
    return true;
  };

  const drawSectionHeading = (title: string) => {
    ctx.fillStyle = COLOR.accent;
    ctx.font = fontSpec(8.5, true);
    ctx.fillText(title, MARGIN_X, y + 9);
    ctx.strokeStyle = COLOR.accent;
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, y + 13);
    ctx.lineTo(MARGIN_X + CONTENT_W, y + 13);
    ctx.stroke();
    y += 18;
  };

  // --- Strana 1: Hlavicka ---
  startPage(false);

  const statusLabel = envelope.status !== null
    ? `Stav ${envelope.status}${envelope.statusText ? ` – ${envelope.statusText}` : ""}`
    : null;
  if (statusLabel) {
    const pal = statusPalette(envelope.status);
    ctx.font = fontSpec(8, true);
    const pillPadX = 9;
    const pillW = Math.min(230, ctx.measureText(statusLabel).width + pillPadX * 2);
    const pillH = 20;
    const pillX = MARGIN_X + CONTENT_W - pillW;
    const pillY = y + 2;
    ctx.fillStyle = pal.bg;
    roundedRect(ctx, pillX, pillY, pillW, pillH, 4);
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.fillStyle = pal.text;
    ctx.textAlign = "center";
    ctx.fillText(statusLabel, pillX + pillW / 2, pillY + 13, pillW - 8);
    ctx.textAlign = "left";
  }

  ctx.fillStyle = COLOR.ink;
  ctx.font = fontSpec(15, true);
  ctx.fillText("DORUČENKA DATOVÉ ZPRÁVY", MARGIN_X, y + 14);

  ctx.fillStyle = COLOR.secondary;
  ctx.font = fontSpec(9.5, false);
  ctx.fillText(`${dirLabel}  ·  ID zprávy: ${dmId}`, MARGIN_X, y + 30);

  y += 38;
  ctx.strokeStyle = COLOR.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, y);
  ctx.lineTo(MARGIN_X + CONTENT_W, y);
  ctx.stroke();
  y += 10;

  // --- Karta odesilatele a prijemce ---
  const colGap = 12;
  const colW = (CONTENT_W - colGap) / 2;
  const padX = 10;
  const textMaxW = colW - padX * 2;
  const senderLines = partyCardLines(measureCtx, {
    name: envelope.senderName,
    boxId: envelope.senderBoxId,
    address: envelope.senderAddress,
    orgUnit: envelope.senderOrgUnit,
  }, textMaxW);
  const recipientLines = partyCardLines(measureCtx, {
    name: envelope.recipientName,
    boxId: envelope.recipientBoxId,
    address: envelope.recipientAddress,
    orgUnit: envelope.recipientOrgUnit,
    toHands: envelope.toHands,
  }, textMaxW);

  const linesHeight = (lines: StyledLine[]) => lines.reduce((sum, line) => sum + line.leading, 0);
  const boxH = Math.max(linesHeight(senderLines), linesHeight(recipientLines)) + 20;
  ensureSpace(boxH + 10);

  const drawPartyBox = (x: number, heading: string, lines: StyledLine[]) => {
    ctx.fillStyle = COLOR.cardBg;
    roundedRect(ctx, x, y, colW, boxH, 4);
    ctx.fill();
    ctx.strokeStyle = COLOR.border;
    ctx.lineWidth = 0.75;
    ctx.stroke();

    ctx.fillStyle = COLOR.muted;
    ctx.font = fontSpec(7.5, true);
    ctx.fillText(heading, x + padX, y + 12);

    let ly = y + 24;
    for (const line of lines) {
      ctx.fillStyle = line.color;
      ctx.font = fontSpec(line.size, line.bold);
      ctx.fillText(line.text, x + padX, ly);
      ly += line.leading;
    }
  };
  drawPartyBox(MARGIN_X, "ODESÍLATEL", senderLines);
  drawPartyBox(MARGIN_X + colW + colGap, "PŘÍJEMCE", recipientLines);
  y += boxH + 12;

  // --- Udaje o datove zprave ---
  const kvRows: { label: string; value: string; boldValue?: boolean }[] = [
    { label: "Věc (anotace)", value: envelope.annotation || "—", boldValue: true },
    { label: "ID datové zprávy", value: dmId },
    { label: "Směr", value: dirLabel },
    { label: "Dodáno do schránky", value: formatDateTime(envelope.deliveryTime) },
    { label: "Doručeno", value: envelope.acceptanceTime ? formatDateTime(envelope.acceptanceTime) : "Zatím nedoručeno" },
  ];
  if (envelope.status !== null || envelope.statusText) {
    kvRows.push({
      label: "Stav zprávy",
      value: `${envelope.status ?? ""}${envelope.status !== null && envelope.statusText ? " – " : ""}${envelope.statusText ?? ""}`,
    });
  }
  const msgType = messageTypeText(envelope.messageType);
  if (msgType) kvRows.push({ label: "Typ zprávy", value: msgType });
  if (envelope.senderRefNumber) kvRows.push({ label: "Č. j. odesílatele", value: envelope.senderRefNumber });
  if (envelope.senderIdent) kvRows.push({ label: "Sp. zn. odesílatele", value: envelope.senderIdent });
  if (envelope.recipientRefNumber) kvRows.push({ label: "Č. j. příjemce", value: envelope.recipientRefNumber });
  if (envelope.recipientIdent) kvRows.push({ label: "Sp. zn. příjemce", value: envelope.recipientIdent });
  if (envelope.personalDelivery !== null) kvRows.push({ label: "Do vlastních rukou", value: envelope.personalDelivery ? "Ano" : "Ne" });
  if (envelope.allowSubstDelivery !== null) {
    kvRows.push({ label: "Náhradní doručení (fikce)", value: envelope.allowSubstDelivery ? "Povoleno" : "Vyloučeno" });
  }
  const legal = legalTitleText(envelope.legalTitle);
  if (legal) kvRows.push({ label: "Zákonné zmocnění", value: legal });
  if (envelope.largeVolume) kvRows.push({ label: "Velkoobjemová zpráva", value: "Ano (VoDZ)" });
  if (envelope.attachmentSizeKb !== null) kvRows.push({ label: "Velikost příloh", value: `${envelope.attachmentSizeKb} kB` });

  const labelW = 152;
  const valX = MARGIN_X + labelW + 10;
  const valW = CONTENT_W - labelW - 18;

  const measureKvRow = (row: typeof kvRows[number]) => {
    measureCtx.font = fontSpec(8.5, Boolean(row.boldValue));
    const lines = wrapText(measureCtx, row.value, valW);
    const drawnLines = lines.length > 0 ? lines : ["—"];
    return { row, lines: drawnLines, height: Math.max(16, drawnLines.length * 11 + 5) };
  };
  const measuredKv = kvRows.map(measureKvRow);
  ensureSpace(20 + (measuredKv[0]?.height ?? 18));
  drawSectionHeading("ÚDAJE O DATOVÉ ZPRÁVĚ");

  measuredKv.forEach((item, index) => {
    ensureSpace(item.height);
    if (index % 2 === 1) {
      ctx.fillStyle = COLOR.zebraBg;
      ctx.fillRect(MARGIN_X, y, CONTENT_W, item.height);
    }
    ctx.fillStyle = COLOR.secondary;
    ctx.font = fontSpec(8, true);
    ctx.fillText(item.row.label, MARGIN_X + 6, y + 11);

    ctx.fillStyle = COLOR.ink;
    ctx.font = fontSpec(8.5, Boolean(item.row.boldValue));
    item.lines.forEach((line, lineIdx) => {
      ctx.fillText(line, valX, y + 11 + lineIdx * 11);
    });

    ctx.strokeStyle = COLOR.rowRule;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, y + item.height);
    ctx.lineTo(MARGIN_X + CONTENT_W, y + item.height);
    ctx.stroke();
    y += item.height;
  });
  y += 10;

  // --- Udalosti doruceni ---
  const timeColW = 132;
  const descX = MARGIN_X + timeColW + 10;
  const descW = CONTENT_W - timeColW - 18;

  const drawEventsHeader = () => {
    ctx.fillStyle = COLOR.tableHeadBg;
    ctx.fillRect(MARGIN_X, y, CONTENT_W, 18);
    ctx.fillStyle = COLOR.secondary;
    ctx.font = fontSpec(8, true);
    ctx.fillText("Datum a čas", MARGIN_X + 6, y + 12);
    ctx.fillText("Událost ISDS", descX, y + 12);
    ctx.strokeStyle = COLOR.border;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, y + 18);
    ctx.lineTo(MARGIN_X + CONTENT_W, y + 18);
    ctx.stroke();
    y += 18;
  };

  if (events.length === 0) {
    ensureSpace(44);
    drawSectionHeading("UDÁLOSTI DORUČENÍ");
    ctx.fillStyle = COLOR.muted;
    ctx.font = fontSpec(8.5, false);
    ctx.fillText("ISDS pro tuto zprávu zatím neeviduje žádné události doručení.", MARGIN_X + 4, y + 12);
    y += 22;
  } else {
    const measuredEvents = events.map((event) => {
      measureCtx.font = fontSpec(8.5, false);
      const lines = wrapText(measureCtx, event.description || "—", descW);
      const drawn = lines.length > 0 ? lines : ["—"];
      return {
        time: formatDateTime(event.time),
        lines: drawn,
        height: Math.max(16.5, drawn.length * 10.5 + 6),
      };
    });
    ensureSpace(18 + 18 + (measuredEvents[0]?.height ?? 18));
    drawSectionHeading("UDÁLOSTI DORUČENÍ");
    drawEventsHeader();

    measuredEvents.forEach((ev, idx) => {
      ensureSpace(ev.height, () => {
        drawSectionHeading("UDÁLOSTI DORUČENÍ (pokračování)");
        drawEventsHeader();
      });
      if (idx % 2 === 1) {
        ctx.fillStyle = COLOR.zebraBg;
        ctx.fillRect(MARGIN_X, y, CONTENT_W, ev.height);
      }
      ctx.fillStyle = COLOR.secondary;
      ctx.font = fontSpec(8, false);
      ctx.fillText(ev.time, MARGIN_X + 6, y + 11);

      ctx.fillStyle = COLOR.body;
      ev.lines.forEach((line, lineIdx) => {
        ctx.fillText(line, descX, y + 11 + lineIdx * 10.5);
      });

      ctx.strokeStyle = COLOR.rowRule;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, y + ev.height);
      ctx.lineTo(MARGIN_X + CONTENT_W, y + ev.height);
      ctx.stroke();
      y += ev.height;
    });
    y += 10;
  }

  // --- Prilohy zpravy ---
  if (files.length > 0) {
    const numW = 24;
    const typeW = 92;
    const sizeW = 58;
    const nameX = MARGIN_X + numW + 6;
    const nameW = CONTENT_W - numW - typeW - sizeW - 22;
    const typeX = nameX + nameW + 8;
    const sizeRightX = MARGIN_X + CONTENT_W - 6;

    const drawFilesHeader = () => {
      ctx.fillStyle = COLOR.tableHeadBg;
      ctx.fillRect(MARGIN_X, y, CONTENT_W, 18);
      ctx.fillStyle = COLOR.secondary;
      ctx.font = fontSpec(8, true);
      ctx.fillText("#", MARGIN_X + 6, y + 12);
      ctx.fillText("Název souboru", nameX, y + 12);
      ctx.fillText("Typ", typeX, y + 12);
      ctx.textAlign = "right";
      ctx.fillText("Velikost", sizeRightX, y + 12);
      ctx.textAlign = "left";
      ctx.strokeStyle = COLOR.border;
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, y + 18);
      ctx.lineTo(MARGIN_X + CONTENT_W, y + 18);
      ctx.stroke();
      y += 18;
    };

    const measuredFiles = files.map((file, idx) => {
      measureCtx.font = fontSpec(8.5, false);
      const lines = wrapText(measureCtx, file.originalName || file.name, nameW);
      const drawn = lines.length > 0 ? lines : [file.name];
      return {
        num: `${idx + 1}.`,
        lines: drawn,
        type: metaTypeText(file.metaType),
        size: formatSize(file.bytes.byteLength),
        height: Math.max(16.5, drawn.length * 10.5 + 6),
      };
    });

    ensureSpace(18 + 18 + (measuredFiles[0]?.height ?? 18));
    drawSectionHeading(`PŘÍLOHY DATOVÉ ZPRÁVY (${files.length})`);
    drawFilesHeader();

    measuredFiles.forEach((f, idx) => {
      ensureSpace(f.height, () => {
        drawSectionHeading("PŘÍLOHY DATOVÉ ZPRÁVY (pokračování)");
        drawFilesHeader();
      });
      if (idx % 2 === 1) {
        ctx.fillStyle = COLOR.zebraBg;
        ctx.fillRect(MARGIN_X, y, CONTENT_W, f.height);
      }
      ctx.fillStyle = COLOR.muted;
      ctx.font = fontSpec(8, false);
      ctx.fillText(f.num, MARGIN_X + 6, y + 11);

      ctx.fillStyle = COLOR.body;
      f.lines.forEach((line, lineIdx) => {
        ctx.fillText(line, nameX, y + 11 + lineIdx * 10.5);
      });

      ctx.fillStyle = COLOR.secondary;
      ctx.fillText(f.type, typeX, y + 11, typeW - 6);
      ctx.textAlign = "right";
      ctx.fillText(f.size, sizeRightX, y + 11);
      ctx.textAlign = "left";

      ctx.strokeStyle = COLOR.rowRule;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, y + f.height);
      ctx.lineTo(MARGIN_X + CONTENT_W, y + f.height);
      ctx.stroke();
      y += f.height;
    });
    y += 10;
  }

  // --- Otisk a casove razitko ---
  const secPadX = 10;
  const secTextW = CONTENT_W - secPadX * 2;
  measureCtx.font = fontSpec(8, false);
  const hashLabel = hash ? `Otisk zprávy (${hash.algorithm ?? "hash"}):` : "Otisk zprávy:";
  const hashLines = hash ? wrapText(measureCtx, hash.value, secTextW) : ["Neuveden v XML doručenky"];
  const tsText = hasTimestamp
    ? "Přítomno v podepsané doručence ISDS (pravost podpisu a razítka aplikace LAWOSS neověřuje)"
    : "Neuvedeno (pravost podpisu aplikace LAWOSS neověřuje)";
  const tsLines = wrapText(measureCtx, tsText, secTextW);
  const secH = 12 + (1 + hashLines.length) * 10.5 + 6 + (1 + tsLines.length) * 10.5 + 8;

  ensureSpace(18 + secH);
  drawSectionHeading("KRYPTOGRAFICKÉ ÚDAJE");

  ctx.fillStyle = COLOR.cardBg;
  roundedRect(ctx, MARGIN_X, y, CONTENT_W, secH, 4);
  ctx.fill();
  ctx.strokeStyle = COLOR.border;
  ctx.lineWidth = 0.75;
  ctx.stroke();

  let sy = y + 12;
  ctx.fillStyle = COLOR.secondary;
  ctx.font = fontSpec(7.5, true);
  ctx.fillText(hashLabel, MARGIN_X + secPadX, sy);
  sy += 10.5;
  ctx.fillStyle = COLOR.body;
  ctx.font = fontSpec(7.5, false);
  for (const line of hashLines) {
    ctx.fillText(line, MARGIN_X + secPadX, sy);
    sy += 10.5;
  }
  sy += 3;
  ctx.fillStyle = COLOR.secondary;
  ctx.font = fontSpec(7.5, true);
  ctx.fillText("Kvalifikované časové razítko a pečeť:", MARGIN_X + secPadX, sy);
  sy += 10.5;
  ctx.fillStyle = COLOR.body;
  ctx.font = fontSpec(7.5, false);
  for (const line of tsLines) {
    ctx.fillText(line, MARGIN_X + secPadX, sy);
    sy += 10.5;
  }

  drawFooter(ctx, pageNo);
  hooks.endPage();
  return pageNo;
}

/**
 * Vygeneruje čitelnou vektorovou A4 PDF doručenku datové zprávy z rozbaleného ZFO doručenky
 * (a volitelně doplňkově z rozbalené ZFO samotné zprávy kvůli seznamu příloh a obálce).
 */
export async function renderDeliveryReceiptPdf(input: {
  direction: Direction;
  receipt: ParsedZfo;
  message?: ParsedZfo | null;
  generatedAt?: Date;
}): Promise<Uint8Array> {
  await ensureFonts();
  const { PDFDocument, createCanvas } = await nativeCanvas();

  const plan: RenderPlan = {
    direction: input.direction,
    envelope: mergeEnvelope(input.receipt.envelope, input.message?.envelope),
    events: input.receipt.events.length > 0 ? input.receipt.events : (input.message?.events ?? []),
    files: input.message?.files ?? [],
    hash: input.receipt.hash ?? input.message?.hash ?? null,
    hasTimestamp: input.receipt.hasTimestamp || Boolean(input.message?.hasTimestamp),
    generatedAt: input.generatedAt ?? new Date(),
  };

  // Jeden rychly merici pruchod pro zjisteni presneho poctu stran ("Strana X / Y") bez duplikace layoutu.
  const scratchCanvas = createCanvas(1, 1);
  const measureCtx = scratchCanvas.getContext("2d");
  const totalPages = renderPages(plan, measureCtx, {
    beginPage: () => measureCtx,
    endPage: () => undefined,
    totalPages: 1,
  });

  const dmId = plan.envelope.id ?? "";
  const pdf = new PDFDocument({
    title: dmId ? `Doručenka datové zprávy ${dmId}` : "Doručenka datové zprávy",
    author: "LAWOSS",
    creator: "LAWOSS ISDS",
  });

  renderPages(plan, measureCtx, {
    beginPage: () => pdf.beginPage(PAGE_WIDTH, PAGE_HEIGHT),
    endPage: () => pdf.endPage(),
    totalPages,
  });

  return new Uint8Array(pdf.close());
}
