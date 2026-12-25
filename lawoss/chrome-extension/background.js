// LAWOSS: bočný panel sa otvára ikonou rozšírenia; po stiahnutí zo slovensko.sk sa na ikone ukáže odznak.
import { downloadHost } from "./lib.js";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.downloads.onChanged.addListener(async delta => {
  if (delta.state?.current !== "complete") return;
  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!downloadHost(item)) return;
  await chrome.action.setBadgeBackgroundColor({ color: "#c9a24a" });
  await chrome.action.setBadgeText({ text: "•" });
});
