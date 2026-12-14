// LAWOSS bočný panel: zoznam súborov stiahnutých zo slovensko.sk a príprava podania. Do stránky portálu nezasahuje.
import { fileLabel, formatSize, NATIVE_HOST, recentPortalDownloads, saveRequest } from "./lib.js";

const msg = (key, sub) => chrome.i18n.getMessage(key, sub) || key;
const $ = id => document.getElementById(id);
for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = msg(node.dataset.i18n);
document.documentElement.lang = chrome.i18n.getUILanguage().split("-")[0];

/** Jedna požiadavka do appky. Chyba spojenia (appka nebeží, hostiteľ nie je zapnutý) je stav, nie výnimka. */
async function ask(request) {
  try { return await chrome.runtime.sendNativeMessage(NATIVE_HOST, request) ?? { status: "failed" }; }
  catch { return { status: "disconnected" }; }
}

const outcome = response => response.status === "saved" ? [msg("saved", response.inputId ?? ""), "ok"]
  : response.status === "prepared" ? [msg("prepared"), "ok"]
  : response.status === "cancelled" ? [msg("cancelled"), ""]
  : response.status === "busy" ? [msg("busy"), "bad"]
  : response.status === "disconnected" ? [msg("disconnected"), "bad"]
  : [msg("failed"), "bad"];

async function refreshStatus() {
  const connected = (await ask({ command: "status" })).status === "ready";
  $("status").textContent = connected ? msg("connected") : "";
  $("status").className = connected ? "ok" : "";
  if (!connected) $("filing-result").textContent = msg("disconnected");
  return connected;
}

async function refreshList() {
  const items = recentPortalDownloads(await chrome.downloads.search({ orderBy: ["-startTime"], limit: 200, state: "complete" }));
  const list = $("recent");
  list.replaceChildren(...items.map(item => {
    const li = document.createElement("li");
    const name = Object.assign(document.createElement("span"), { className: "name", textContent: fileLabel(item.filename) });
    const meta = Object.assign(document.createElement("span"), { className: "meta", textContent: [formatSize(item.fileSize), new URL(item.finalUrl || item.url).hostname].filter(Boolean).join(" · ") });
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: msg("save") });
    const result = Object.assign(document.createElement("span"), { className: "result" });
    result.setAttribute("role", "status");
    button.addEventListener("click", async () => {
      const request = saveRequest(item);
      if (!request) return;
      button.disabled = true;
      result.textContent = msg("working");
      const [text, tone] = outcome(await ask(request));
      result.textContent = text; result.className = `result ${tone}`;
      button.disabled = false;
    });
    li.append(name, meta, button, result);
    return li;
  }));
  $("empty").hidden = items.length > 0;
}

$("refresh").addEventListener("click", () => { void refreshStatus(); void refreshList(); });
$("filing").addEventListener("click", async () => {
  $("filing").disabled = true;
  $("filing-result").textContent = msg("working");
  const [text, tone] = outcome(await ask({ command: "prepareForFiling" }));
  $("filing-result").textContent = text; $("filing-result").className = `muted ${tone}`;
  $("filing").disabled = false;
});
chrome.downloads.onChanged.addListener(delta => { if (delta.state?.current === "complete") void refreshList(); });
void chrome.action.setBadgeText({ text: "" });
void refreshStatus();
void refreshList();
