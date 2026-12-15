// LAWOSS #727: čisté funkcie rozšírenia. Syntetické položky sťahovania.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { downloadHost, recentPortalDownloads, saveRequest, slovenskoSkHost } from "./lib.js";

test("only https slovensko.sk and its subdomains count as the portal", () => {
  assert.equal(slovenskoSkHost("https://www.slovensko.sk/x"), "www.slovensko.sk");
  assert.equal(slovenskoSkHost("https://nove.slovensko.sk/"), "nove.slovensko.sk");
  assert.equal(slovenskoSkHost("https://slovensko.sk.example.com/"), null);
  assert.equal(slovenskoSkHost("https://evilslovensko.sk/"), null);
  assert.equal(slovenskoSkHost("http://www.slovensko.sk/"), null);
  assert.equal(slovenskoSkHost("blob:https://www.slovensko.sk/1"), null);
  assert.equal(downloadHost({ url: "https://example.com/r", finalUrl: "https://schranka.slovensko.sk/a.pdf" }), "schranka.slovensko.sk");
});

test("the list keeps existing finished portal downloads, newest first, and the request carries no page data", () => {
  const items = [
    { id: 1, state: "complete", exists: true, filename: "/Users/syn/Downloads/a.pdf", url: "https://www.slovensko.sk/a", endTime: "2026-12-14T10:00:00Z", fileSize: 10 },
    { id: 2, state: "complete", exists: true, filename: "/Users/syn/Downloads/b.pdf", url: "https://example.com/b", endTime: "2026-12-14T11:00:00Z" },
    { id: 3, state: "complete", exists: false, filename: "/Users/syn/Downloads/c.pdf", url: "https://www.slovensko.sk/c", endTime: "2026-12-14T12:00:00Z" },
    { id: 4, state: "in_progress", filename: "/Users/syn/Downloads/d.pdf", url: "https://www.slovensko.sk/d" },
    { id: 5, state: "complete", exists: true, filename: "/Users/syn/Downloads/e.pdf", url: "https://nove.slovensko.sk/e", endTime: "2026-12-14T13:00:00Z", fileSize: 20 },
  ];
  assert.deepEqual(recentPortalDownloads(items).map(item => item.id), [5, 1]);
  assert.deepEqual(saveRequest(items[0]), { command: "saveToMatter", download: { id: 1, path: "/Users/syn/Downloads/a.pdf", host: "www.slovensko.sk", size: 10 } });
  assert.equal(saveRequest(items[1]), null);
});

test("the manifest asks for no site access and injects nothing into pages", () => {
  const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.permissions.sort(), ["downloads", "nativeMessaging", "sidePanel"]);
  for (const key of ["host_permissions", "optional_host_permissions", "content_scripts", "optional_permissions", "web_accessible_resources", "externally_connectable"]) assert.equal(manifest[key], undefined, key);
});
