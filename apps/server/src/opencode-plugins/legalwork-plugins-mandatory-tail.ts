import { combinedPlugin } from "./combined-plugins.js";
import plugin0 from "./legalwork-tool-image-originals.js";
import plugin1 from "./legalwork-managed-config.js";
import plugin2 from "./legalwork-model-catalog.js";
import plugin3 from "./legalwork-commands.js";
import plugin4 from "./legalwork-org-policy-guard.js";
import plugin5 from "./legalwork-sandbox.js";
import plugin6 from "./legalwork-legalmemory.js";
// 🟡 LAWOSS: linked client folders and outside clients, after managed-config (PATCHES.md).
import linkedFolders from "./lawoss-linked-folders.js";
import outsideConfig from "./lawoss-outside-config.js";
// 🟡 LAWOSS: oMLX na Macu sa objaví sám ako Ollama, pred výberom modelov projektu (PATCHES.md).
import omlx from "./lawoss-omlx.js";

/** The process-owned plugins after the image capture plugin. Guards repeated from the shared document start only if it did not start them. See combined-plugins.ts. */
export default combinedPlugin("legalwork.plugins.mandatory-tail", [plugin0, omlx, plugin1, plugin2, plugin3, plugin4, plugin5, plugin6, linkedFolders, outsideConfig]);
