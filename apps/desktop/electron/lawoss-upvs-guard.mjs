// LAWOSS: zdieľaný vstavaný prehliadač nesmie otvoriť slovensko.sk (ÚPVS).
//
// Tú istú reláciu (`persist:legalwork-browser`) ovláda aj agent (broker aj natívny panel), a to podľa
// sieťovej politiky chatu, nie podľa domény. Prihlásená schránka v nej by agentovi dovolila potvrdiť
// doručenku (fikcia doručenia, § 32 ods. 5 z. č. 305/2013 Z. z.) alebo odoslať podanie. Čl. 3 ods. 3
// Všeobecných podmienok ÚPVS (účinné 20. 5. 2026) navyše dovoľuje automatizáciu len cez integráciu s DIZ.
// Preto sa každá požiadavka na domény ÚPVS v tejto relácii zruší ešte pred odoslaním (onBeforeSendHeaders,
// teda pred odoslaním hlavičiek aj tela) a uložené cookies týchto domén sa zmažú.
// Návrh: lawOSS-like-SK-CZ specs/2026-12-14-slovensko-sk-v-prehliadaci.md (nápad 86).

const UPVS_DOMAINS = ["slovensko.sk", "upvs.gov.sk", "upvsfix.gov.sk", "upvsfixnew.gov.sk"];
export const UPVS_URL_PATTERNS = UPVS_DOMAINS.flatMap(domain => [`*://${domain}/*`, `*://*.${domain}/*`]);
const WEB_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

export function isUpvsHost(hostname) {
  if (typeof hostname !== "string") return false;
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return UPVS_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

export function isUpvsUrl(value) {
  try {
    const url = new URL(value);
    return WEB_PROTOCOLS.has(url.protocol) && isUpvsHost(url.hostname);
  } catch { return false; }
}

/**
 * Nainštaluje zámok na reláciu prehliadača. `notify` sa volá pri zablokovanej stránke (nie pri podzdrojoch),
 * najviac raz za `quietMs`. Bez `webRequest` sa nespustí: zámok sa nesmie potichu vynechať.
 * @param {Pick<import("electron").Session, "webRequest" | "cookies"> | Record<string, unknown>} browserSession
 * @param {{ notify?: (url: string) => void, now?: () => number, quietMs?: number, logger?: { warn?: (...args: unknown[]) => void } }} [options]
 */
export function installUpvsGuard(browserSession, { notify = () => {}, now = Date.now, quietMs = 60_000, logger = console } = {}) {
  const webRequest = /** @type {import("electron").WebRequest | undefined} */ (browserSession?.webRequest);
  if (typeof webRequest?.onBeforeSendHeaders !== "function") throw new Error("The slovensko.sk guard requires the browser session's webRequest.");
  let lastNotice = -Infinity;
  webRequest.onBeforeSendHeaders({ urls: UPVS_URL_PATTERNS }, (details, callback) => {
    if (!isUpvsUrl(details.url)) { callback({}); return; }
    callback({ cancel: true });
    if (details.resourceType !== "mainFrame" || now() - lastNotice < quietMs) return;
    lastNotice = now();
    try { notify(details.url); } catch (error) { logger.warn?.("[lawoss] slovensko.sk notice failed", error); }
  });
  void removeUpvsCookies(browserSession, logger);
  return () => webRequest.onBeforeSendHeaders({ urls: UPVS_URL_PATTERNS }, null);
}

/**
 * @param {Pick<import("electron").Session, "webRequest" | "cookies"> | Record<string, unknown>} browserSession
 * @param {{ warn?: (...args: unknown[]) => void }} [logger]
 */
export async function removeUpvsCookies(browserSession, logger = console) {
  const cookies = /** @type {import("electron").Cookies | undefined} */ (browserSession?.cookies);
  if (typeof cookies?.get !== "function") return 0;
  let removed = 0;
  try {
    for (const cookie of await cookies.get({})) {
      const host = String(cookie.domain ?? "").replace(/^\./, "");
      if (!isUpvsHost(host)) continue;
      await cookies.remove(`${cookie.secure ? "https" : "http"}://${host}${cookie.path || "/"}`, cookie.name);
      removed += 1;
    }
  } catch (error) { logger.warn?.("[lawoss] slovensko.sk cookies could not be removed", error); }
  return removed;
}
