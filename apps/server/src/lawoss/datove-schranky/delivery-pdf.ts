/**
 * Vektorový generátor A4 PDF doručenky datové zprávy (`DOD_<dmID>.pdf`)
 * ve vizuálním stylu webové aplikace Datových schránek (`mojedatovaschranka.cz` / `datovka.gov.cz`).
 */
import type { PDFDocument } from "@napi-rs/canvas";
import { nativeCanvas, pdfAsset } from "../../document-preparation/lazy-assets.js";
import type { Direction, MessageEnvelope, MessageHash, ParsedZfo } from "./isds-runtime.js";

type DrawCtx = ReturnType<PDFDocument["beginPage"]>;

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 40;
const CONTENT_W = PAGE_WIDTH - MARGIN_X * 2;
const BANNER_H = 42;
const STRIPE_H = 3.5;
const FOOTER_RULE_Y = 796;
const MAX_BODY_Y = 782;

const REGULAR_FAMILY = "LawossReceiptSans";
const BOLD_FAMILY = "LawossReceiptSansBold";

// Barvy z oficialniho Gov Design Systemu portalu datovka.gov.cz / mojedatovaschranka.cz
const COLOR = {
  blue: "#2362A2",
  blueDark: "#254E80",
  gold: "#FCB713",
  white: "#FFFFFF",
  ink: "#222222",
  body: "#3B3B3B",
  muted: "#686868",
  lightMuted: "#888888",
  ruleStrong: "#B8C0CC",
  ruleDashed: "#C8CED6",
  ruleThin: "#E0E4E8",
  cardBorder: "#DDE2E8",
  pdfBadge: "#C52A3A",
  docBadge: "#2362A2",
  xlsBadge: "#2E7D32",
  otherBadge: "#686868",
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

function drawDashedRule(ctx: DrawCtx, x1: number, y: number, x2: number, color: string = COLOR.ruleDashed): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.7;
  ctx.setLineDash([2.5, 2]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawSolidRule(ctx: DrawCtx, x1: number, y: number, x2: number, color: string = COLOR.ruleThin, width = 0.65): void {
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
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
      // Deleni dlouhych retezcu bez mezer (otisky SHA-256, nazvy souboru).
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
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2).replace(".", ",")} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace(".", ",")} MB`;
}

function fileExtension(name: string): string {
  const clean = name.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "SOUBOR";
  return clean.slice(dot + 1).toUpperCase().slice(0, 6);
}

function badgeColor(ext: string): string {
  if (ext === "PDF") return COLOR.pdfBadge;
  if (ext === "DOC" || ext === "DOCX" || ext === "ODT" || ext === "RTF") return COLOR.docBadge;
  if (ext === "XLS" || ext === "XLSX" || ext === "ODS" || ext === "CSV") return COLOR.xlsBadge;
  return COLOR.otherBadge;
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
  if (code === "V") return "Veřejná datová zpráva (V)";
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

/** Minimalisticka vektorova znacka ISDS (zluta obalka + sipka) jako v hlavicce mojedatovaschranka.cz. */
function drawIsdsMark(ctx: DrawCtx, x: number, y: number): void {
  ctx.save();
  ctx.strokeStyle = COLOR.gold;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(x, y, 22, 15);
  ctx.moveTo(x, y + 1);
  ctx.lineTo(x + 11, y + 8.5);
  ctx.lineTo(x + 22, y + 1);
  ctx.stroke();
  ctx.restore();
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
  const breadcrumbFolder = direction === "received" ? "PŘIJATÉ ZPRÁVY" : "ODESLANÉ ZPRÁVY";
  const generatedLabel = formatDateTime(generatedAt);

  let pageNo = 0;
  let ctx!: DrawCtx;
  let y = BANNER_H + STRIPE_H + 14;

  const drawFooter = (currentCtx: DrawCtx, currentPage: number) => {
    drawSolidRule(currentCtx, MARGIN_X, FOOTER_RULE_Y, MARGIN_X + CONTENT_W, COLOR.ruleDashed, 0.7);

    currentCtx.textBaseline = "alphabetic";
    currentCtx.textAlign = "left";
    currentCtx.fillStyle = COLOR.body;
    currentCtx.font = fontSpec(7.5, true);
    currentCtx.fillText(`Čitelný opis doručenky datové zprávy ISDS · ID ${dmId}`, MARGIN_X, FOOTER_RULE_Y + 12);

    currentCtx.fillStyle = COLOR.muted;
    currentCtx.font = fontSpec(7, false);
    currentCtx.fillText(
      `Originální elektronickou pečeť a kvalifikované časové razítko nese soubor DOD_${dmId}.zfo.`,
      MARGIN_X,
      FOOTER_RULE_Y + 23,
    );

    currentCtx.textAlign = "right";
    currentCtx.fillStyle = COLOR.body;
    currentCtx.font = fontSpec(7.5, true);
    currentCtx.fillText(`Strana ${currentPage} / ${hooks.totalPages}`, MARGIN_X + CONTENT_W, FOOTER_RULE_Y + 12);

    currentCtx.fillStyle = COLOR.muted;
    currentCtx.font = fontSpec(7, false);
    currentCtx.fillText(`Vytištěno: ${generatedLabel}`, MARGIN_X + CONTENT_W, FOOTER_RULE_Y + 23);
    currentCtx.textAlign = "left";
  };

  const drawBrandHeader = (c: DrawCtx, continuation: boolean) => {
    c.fillStyle = COLOR.blue;
    c.fillRect(0, 0, PAGE_WIDTH, BANNER_H);
    c.fillStyle = COLOR.gold;
    c.fillRect(0, BANNER_H, PAGE_WIDTH, STRIPE_H);

    drawIsdsMark(c, MARGIN_X, 13.5);

    c.textBaseline = "alphabetic";
    c.textAlign = "left";
    c.fillStyle = COLOR.white;
    c.font = fontSpec(11, true);
    c.fillText("DATOVÉ SCHRÁNKY", MARGIN_X + 30, 20);

    c.fillStyle = "#DCE8F5";
    c.font = fontSpec(8, false);
    c.fillText(
      continuation ? "DORUČENKA DATOVÉ ZPRÁVY (pokračování)" : "DORUČENKA DATOVÉ ZPRÁVY",
      MARGIN_X + 30,
      32,
    );

    c.textAlign = "right";
    c.fillStyle = COLOR.white;
    c.font = fontSpec(9.5, true);
    c.fillText(`ID: ${dmId}`, MARGIN_X + CONTENT_W, 20);

    c.fillStyle = "#DCE8F5";
    c.font = fontSpec(8, false);
    c.fillText(dirLabel, MARGIN_X + CONTENT_W, 32);
    c.textAlign = "left";
  };

  const startPage = (continuation: boolean) => {
    if (pageNo > 0) {
      drawFooter(ctx, pageNo);
      hooks.endPage();
    }
    pageNo += 1;
    ctx = hooks.beginPage(pageNo);
    drawBrandHeader(ctx, continuation);
    y = BANNER_H + STRIPE_H + 14;
  };

  const ensureSpace = (needed: number, onBreak?: () => void) => {
    if (y + needed <= MAX_BODY_Y) return false;
    startPage(true);
    onBreak?.();
    return true;
  };

  const drawEyebrow = (label: string, topY: number) => {
    ctx.fillStyle = COLOR.muted;
    ctx.font = fontSpec(7.5, false);
    ctx.fillText(label, MARGIN_X, topY + 8);
  };

  // --- Strana 1 ---
  startPage(false);

  // Drobeckova navigace jako v Detailu zpravy na mojedatovaschranka.cz
  ctx.font = fontSpec(8, true);
  ctx.fillStyle = COLOR.blue;
  ctx.fillText(breadcrumbFolder, MARGIN_X, y + 8);
  const w1 = ctx.measureText(breadcrumbFolder).width;
  ctx.fillStyle = COLOR.muted;
  ctx.font = fontSpec(8, false);
  ctx.fillText("  ›  ", MARGIN_X + w1, y + 8);
  const w2 = ctx.measureText("  ›  ").width;
  ctx.fillStyle = COLOR.body;
  ctx.font = fontSpec(8, true);
  ctx.fillText(`DETAIL ZPRÁVY ${dmId}`, MARGIN_X + w1 + w2, y + 8);
  y += 14;
  drawSolidRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W, COLOR.ruleStrong, 0.9);
  y += 10;

  // Pomocnik pro blok ODESILATEL / ADRESAT
  const drawPartySection = (
    eyebrow: string,
    name: string | null,
    boxId: string | null,
    address: string | null,
    extraParts: (string | null)[],
  ) => {
    measureCtx.font = fontSpec(11.5, false);
    const nameLines = wrapText(measureCtx, name || "Neuvedeno", CONTENT_W);
    const metaParts = [
      `ID: ${boxId ?? "—"}`,
      address || null,
      ...extraParts,
    ].filter((item): item is string => Boolean(item && item.trim()));
    const metaLineText = metaParts.join("  ·  ");
    measureCtx.font = fontSpec(8, false);
    const metaLines = wrapText(measureCtx, metaLineText, CONTENT_W);

    const h = 11 + nameLines.length * 14 + metaLines.length * 11 + 8;
    ensureSpace(h);

    drawEyebrow(eyebrow, y);
    y += 12;

    ctx.fillStyle = COLOR.ink;
    ctx.font = fontSpec(11.5, false);
    for (const line of nameLines) {
      ctx.fillText(line, MARGIN_X, y + 9);
      y += 14;
    }

    ctx.fillStyle = COLOR.muted;
    ctx.font = fontSpec(8, false);
    for (const line of metaLines) {
      ctx.fillText(line, MARGIN_X, y + 8);
      y += 11;
    }

    y += 3;
    drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
    y += 9;
  };

  drawPartySection(
    "ODESÍLATEL",
    envelope.senderName,
    envelope.senderBoxId,
    envelope.senderAddress,
    [envelope.senderOrgUnit ? `Org. složka: ${envelope.senderOrgUnit}` : null],
  );

  drawPartySection(
    "ADRESÁT",
    envelope.recipientName,
    envelope.recipientBoxId,
    envelope.recipientAddress,
    [
      envelope.recipientOrgUnit ? `Org. složka: ${envelope.recipientOrgUnit}` : null,
      envelope.toHands ? `K rukám: ${envelope.toHands}` : null,
    ],
  );

  // PREDMET
  measureCtx.font = fontSpec(11, false);
  const subjectLines = wrapText(measureCtx, envelope.annotation || "—", CONTENT_W);
  const subjectDrawn = subjectLines.length > 0 ? subjectLines : ["—"];
  ensureSpace(12 + subjectDrawn.length * 14 + 10);
  drawEyebrow("PŘEDMĚT", y);
  y += 12;
  ctx.fillStyle = COLOR.ink;
  ctx.font = fontSpec(11, false);
  for (const line of subjectDrawn) {
    ctx.fillText(line, MARGIN_X, y + 9);
    y += 13.5;
  }
  y += 3;
  drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
  y += 9;

  // DORUCENKA souhrnny radek jako ve webove aplikaci (`Doručeno dd.mm.rrrr hh:mm:ss   ID: ... · Typ: ...`)
  const primaryStampLabel = envelope.acceptanceTime ? "Doručeno" : "Dodáno";
  const primaryStampValue = formatDateTime(envelope.acceptanceTime ?? envelope.deliveryTime);
  const statusSuffix = envelope.statusText ? `  ·  Stav: ${envelope.statusText}` : "";
  const rightMetaText = `ID: ${dmId}  ·  Typ: ${dirLabel}${statusSuffix}`;

  ensureSpace(36);
  drawEyebrow("DORUČENKA", y);
  y += 12;

  ctx.fillStyle = COLOR.ink;
  ctx.font = fontSpec(10, true);
  ctx.fillText(primaryStampLabel, MARGIN_X, y + 9);
  const stampLabelW = ctx.measureText(primaryStampLabel).width;
  ctx.font = fontSpec(10, false);
  ctx.fillText(` ${primaryStampValue}`, MARGIN_X + stampLabelW + 2, y + 9);
  const leftSummaryW = stampLabelW + ctx.measureText(` ${primaryStampValue}`).width + 14;

  ctx.font = fontSpec(8, false);
  const availRightW = CONTENT_W - leftSummaryW;
  if (ctx.measureText(rightMetaText).width <= availRightW) {
    ctx.fillStyle = COLOR.muted;
    ctx.textAlign = "right";
    ctx.fillText(rightMetaText, MARGIN_X + CONTENT_W, y + 8.5);
    ctx.textAlign = "left";
    y += 14;
  } else {
    y += 13;
    ctx.fillStyle = COLOR.muted;
    for (const line of wrapText(measureCtx, rightMetaText, CONTENT_W)) {
      ctx.fillText(line, MARGIN_X, y + 8);
      y += 11;
    }
  }
  y += 3;
  drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
  y += 9;

  // UDALOSTI ZPRAVY (cisty bezrameckovy seznam oddeleny carkovanou linkou)
  const timeColW = 118;
  const descX = MARGIN_X + timeColW + 8;
  const descW = CONTENT_W - timeColW - 8;

  if (events.length === 0) {
    ensureSpace(34);
    drawEyebrow("UDÁLOSTI ZPRÁVY", y);
    y += 12;
    ctx.fillStyle = COLOR.muted;
    ctx.font = fontSpec(8.5, false);
    ctx.fillText("ISDS pro tuto zprávu zatím neeviduje žádné události doručení.", MARGIN_X, y + 8);
    y += 16;
    drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
    y += 9;
  } else {
    const measuredEvents = events.map((event) => {
      measureCtx.font = fontSpec(8.5, false);
      const lines = wrapText(measureCtx, event.description || "—", descW);
      const drawn = lines.length > 0 ? lines : ["—"];
      return {
        time: formatDateTime(event.time),
        lines: drawn,
        height: Math.max(15, drawn.length * 10.5 + 5),
      };
    });

    ensureSpace(14 + (measuredEvents[0]?.height ?? 16));
    drawEyebrow("UDÁLOSTI ZPRÁVY", y);
    y += 12;

    measuredEvents.forEach((ev, idx) => {
      ensureSpace(ev.height, () => {
        drawEyebrow("UDÁLOSTI ZPRÁVY (pokračování)", y);
        y += 12;
      });
      ctx.fillStyle = COLOR.body;
      ctx.font = fontSpec(8.5, false);
      ctx.fillText(ev.time, MARGIN_X, y + 9);

      ctx.fillStyle = COLOR.ink;
      ev.lines.forEach((line, lineIdx) => {
        ctx.fillText(line, descX, y + 9 + lineIdx * 10.5);
      });

      y += ev.height;
      if (idx < measuredEvents.length - 1) {
        drawDashedRule(ctx, MARGIN_X, y - 2, MARGIN_X + CONTENT_W, COLOR.ruleThin);
      }
    });
    y += 2;
    drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
    y += 9;
  }

  // PRILOHY (bily ramecek s typovym stitkem PDF / DOCX jako ve webove aplikaci)
  if (files.length > 0) {
    const badgeW = 28;
    const metaW = 148;
    const nameX = MARGIN_X + badgeW + 16;
    const nameW = CONTENT_W - badgeW - metaW - 28;

    const measuredFiles = files.map((file) => {
      const displayName = file.originalName || file.name;
      const ext = fileExtension(displayName);
      measureCtx.font = fontSpec(8.5, true);
      const lines = wrapText(measureCtx, displayName, nameW);
      const drawn = lines.length > 0 ? lines : [file.name];
      return {
        ext,
        badgeBg: badgeColor(ext),
        lines: drawn,
        meta: `${ext} · ${formatSize(file.bytes.byteLength)} · ${metaTypeText(file.metaType)}`,
        height: Math.max(21, drawn.length * 10.5 + 9),
      };
    });

    ensureSpace(14 + (measuredFiles[0]?.height ?? 21));
    drawEyebrow(`PŘÍLOHY (${files.length})`, y);
    y += 12;

    const drawFileCardRow = (f: typeof measuredFiles[number], isFirstOnBlock: boolean, isLastOnPage: boolean) => {
      ctx.fillStyle = COLOR.white;
      ctx.fillRect(MARGIN_X, y, CONTENT_W, f.height);

      // Leva, prava a spodni/horni linka karty (cista bila bunka bez pozadi)
      ctx.strokeStyle = COLOR.cardBorder;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      if (isFirstOnBlock) {
        ctx.moveTo(MARGIN_X, y);
        ctx.lineTo(MARGIN_X + CONTENT_W, y);
      }
      ctx.moveTo(MARGIN_X, y);
      ctx.lineTo(MARGIN_X, y + f.height);
      ctx.moveTo(MARGIN_X + CONTENT_W, y);
      ctx.lineTo(MARGIN_X + CONTENT_W, y + f.height);
      if (isLastOnPage) {
        ctx.moveTo(MARGIN_X, y + f.height);
        ctx.lineTo(MARGIN_X + CONTENT_W, y + f.height);
      }
      ctx.stroke();

      if (!isFirstOnBlock) {
        drawSolidRule(ctx, MARGIN_X + 1, y, MARGIN_X + CONTENT_W - 1, COLOR.ruleThin, 0.5);
      }

      // Ikona typu souboru
      const badgeX = MARGIN_X + 8;
      const badgeY = y + (f.height - 13) / 2;
      ctx.fillStyle = f.badgeBg;
      roundedRect(ctx, badgeX, badgeY, badgeW, 13, 2);
      ctx.fill();
      ctx.fillStyle = COLOR.white;
      ctx.font = fontSpec(6.5, true);
      ctx.textAlign = "center";
      ctx.fillText(f.ext, badgeX + badgeW / 2, badgeY + 8.8, badgeW - 3);
      ctx.textAlign = "left";

      // Nazev souboru v modre (odkazovy styl mojedatovaschranka.cz)
      ctx.fillStyle = COLOR.blue;
      ctx.font = fontSpec(8.5, true);
      f.lines.forEach((line, lineIdx) => {
        ctx.fillText(line, nameX, y + 13 + lineIdx * 10.5);
      });

      // Prava metadata
      ctx.fillStyle = COLOR.muted;
      ctx.font = fontSpec(7.5, false);
      ctx.textAlign = "right";
      ctx.fillText(f.meta, MARGIN_X + CONTENT_W - 8, y + 13, metaW);
      ctx.textAlign = "left";

      y += f.height;
    };

    let firstInBlock = true;
    measuredFiles.forEach((f, idx) => {
      const nextHeight = measuredFiles[idx + 1]?.height ?? 0;
      const broke = ensureSpace(f.height, () => {
        drawEyebrow("PŘÍLOHY (pokračování)", y);
        y += 12;
        firstInBlock = true;
      });
      if (broke) firstInBlock = true;
      const willBreakNext = idx < measuredFiles.length - 1 && y + f.height + nextHeight > MAX_BODY_Y;
      drawFileCardRow(f, firstInBlock, idx === measuredFiles.length - 1 || willBreakNext);
      firstInBlock = false;
    });
    y += 10;
  }

  // CISLA JEDNACI A SPISOVE ZNACKY
  ensureSpace(48);
  drawEyebrow("ČÍSLA JEDNACÍ A SPISOVÉ ZNAČKY", y);
  y += 12;

  const refColW = CONTENT_W / 2 - 8;
  const refRightX = MARGIN_X + CONTENT_W / 2 + 8;
  const drawRefPair = (leftLabel: string, leftVal: string | null, rightLabel: string, rightVal: string | null) => {
    const drawSide = (x: number, label: string, val: string | null) => {
      ctx.fillStyle = COLOR.muted;
      ctx.font = fontSpec(8, false);
      ctx.fillText(label, x, y + 8.5);
      const lw = ctx.measureText(label).width;
      ctx.fillStyle = COLOR.ink;
      ctx.font = fontSpec(8, Boolean(val));
      ctx.fillText(val || "--", x + lw + 4, y + 8.5, refColW - lw - 4);
    };
    drawSide(MARGIN_X, leftLabel, leftVal);
    drawSide(refRightX, rightLabel, rightVal);
    y += 14;
  };
  const ownRef = direction === "received" ? envelope.recipientRefNumber : envelope.senderRefNumber;
  const ownIdent = direction === "received" ? envelope.recipientIdent : envelope.senderIdent;
  const otherRef = direction === "received" ? envelope.senderRefNumber : envelope.recipientRefNumber;
  const otherIdent = direction === "received" ? envelope.senderIdent : envelope.recipientIdent;
  drawRefPair("Naše č. jednací:", ownRef, "Vaše č. jednací:", otherRef);
  drawRefPair("Naše spisová značka:", ownIdent, "Vaše spisová značka:", otherIdent);
  y += 2;
  drawDashedRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W);
  y += 9;

  // OSTATNI PARAMETRY ZPRAVY + ZABEZPECENI (bila tabulka se tenkymi vodorovnymi linkami jako Podaci razitko)
  const kvRows: { label: string; value: string }[] = [
    { label: "Dodáno do datové schránky", value: formatDateTime(envelope.deliveryTime) },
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
  if (envelope.personalDelivery !== null) {
    kvRows.push({ label: "Do vlastních rukou", value: envelope.personalDelivery ? "Ano" : "Ne" });
  }
  if (envelope.allowSubstDelivery !== null) {
    kvRows.push({ label: "Náhradní doručení (fikce)", value: envelope.allowSubstDelivery ? "Povoleno" : "Vyloučeno" });
  }
  const legal = legalTitleText(envelope.legalTitle);
  if (legal) kvRows.push({ label: "Zákonné zmocnění", value: legal });
  if (envelope.largeVolume) kvRows.push({ label: "Velkoobjemová zpráva (VoDZ)", value: "Ano" });
  if (envelope.attachmentSizeKb !== null) kvRows.push({ label: "Velikost příloh", value: `${envelope.attachmentSizeKb} kB` });

  kvRows.push({
    label: hash ? `Otisk zprávy (${hash.algorithm ?? "hash"})` : "Otisk zprávy",
    value: hash ? hash.value : "Neuveden v XML doručenky",
  });
  kvRows.push({
    label: "Kvalifikované časové razítko",
    value: hasTimestamp
      ? "Přítomno v podepsané doručence ISDS (pravost pečetí LAWOSS neověřuje)"
      : "Neuvedeno (pravost podpisu LAWOSS neověřuje)",
  });

  const labelW = 158;
  const valX = MARGIN_X + labelW + 10;
  const valW = CONTENT_W - labelW - 12;

  const measuredKv = kvRows.map((row) => {
    measureCtx.font = fontSpec(8, false);
    const lines = wrapText(measureCtx, row.value, valW);
    const drawn = lines.length > 0 ? lines : ["—"];
    return { label: row.label, lines: drawn, height: Math.max(15, drawn.length * 10 + 5) };
  });

  ensureSpace(14 + (measuredKv[0]?.height ?? 16));
  drawEyebrow("OSTATNÍ PARAMETRY A ZABEZPEČENÍ ZPRÁVY", y);
  y += 11;

  measuredKv.forEach((item) => {
    ensureSpace(item.height, () => {
      drawEyebrow("OSTATNÍ PARAMETRY A ZABEZPEČENÍ ZPRÁVY (pokračování)", y);
      y += 11;
    });
    ctx.fillStyle = COLOR.ink;
    ctx.font = fontSpec(8, false);
    ctx.fillText(item.label, MARGIN_X, y + 10);

    ctx.fillStyle = COLOR.body;
    ctx.font = fontSpec(8, false);
    item.lines.forEach((line, lineIdx) => {
      ctx.fillText(line, valX, y + 10 + lineIdx * 10);
    });

    y += item.height;
    drawSolidRule(ctx, MARGIN_X, y, MARGIN_X + CONTENT_W, COLOR.ruleThin, 0.55);
  });

  drawFooter(ctx, pageNo);
  hooks.endPage();
  return pageNo;
}

/**
 * Vygeneruje čitelnou vektorovou A4 PDF doručenku datové zprávy ve stylu webové aplikace ISDS (`mojedatovaschranka.cz`).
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

  // Jeden rychly merici pruchod pro zjisteni presneho poctu stran ("Strana X / Y").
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
