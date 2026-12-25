# LAWOSS pre slovensko.sk (rozšírenie Chrome)

Bočný panel v Chrome pre ručnú prácu advokáta so schránkou slovensko.sk (lawoss #727, návrh 87 v koordinačnom repe).

- **Uložiť do prípadu:** súbor, ktorý advokát sám stiahne zo `*.slovensko.sk`, LAWOSS po výbere prípadu a potvrdení (cesta, veľkosť, SHA-256) skopíruje do priečinka na zatriedenie ako `IN-00N` so `stiahnute.md` a riadkom vo `VSTUPY.md` (rovnaký zápis ako pri súboroch zo Stiahnutých v #730; ten istý súbor podľa SHA-256 druhýkrát neuloží).
- **Pripraviť z prípadu:** advokát vyberie súbory v prípade, PDF môže podpísať (Chevron7 na Macu, Autogram na Windows) a LAWOSS otvorí priečinok vo Finderi alebo v Prieskumníkovi. Do portálu ich nahrá sám.

## Hranice

- Oprávnenia len `downloads`, `nativeMessaging` a `sidePanel`. Žiadne `host_permissions`, content script ani `tabs`: rozšírenie stránku portálu nečíta, nemení ani neovláda (čl. 3 ods. 3 Všeobecných podmienok ÚPVS, automatizácia len cez integračné rozhrania s DIZ).
- Doručenky a úložné lehoty ostávajú tak, ako ich ukazuje portál. Doručenku potvrdzuje advokát; od nej (alebo po 15 dňoch úložnej lehoty) plynú lehoty (§ 32 ods. 5 zákona č. 305/2013 Z. z.).
- Agent LAWOSS k rozšíreniu ani k natívnemu hostiteľovi prístup nemá. Každý zápis potvrdzuje advokát v natívnom dialógu appky.

## Inštalácia (alfa, macOS a Windows)

1. V LAWOSS: Nastavenia > Integrácie > Rozšírenie Chrome pre slovensko.sk > Zapnúť. Appka zaregistruje hostiteľa `sk.lawoss.slovensko_sk` len pre ID `mijokdkhlcagmgedbdkpbnlpfggnpbod`:
   - macOS: manifest v `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` (aj Chrome Beta a Chromium, ak sú nainštalované),
   - Windows: manifest v `%APPDATA%\<appka>\chrome-bridge\` a kľúče `HKCU\Software\{Google\Chrome,Microsoft\Edge,Chromium}\NativeMessagingHosts\sk.lawoss.slovensko_sk` (bez práv správcu). Spojenie s appkou ide cez pomenovanú rúru s náhodným menom a tokenom. Ukladať sa dá súbor z domovského priečinka mimo `AppData` (typicky `Stiahnuté`).
2. V Chrome: `chrome://extensions` (v Edge `edge://extensions`) > Režim pre vývojárov > Načítať rozbalené > priečinok `chrome-extension` (tlačidlo „Ukázať priečinok rozšírenia“ v appke).
3. Ikonou rozšírenia sa otvorí bočný panel vedľa portálu.

ID rozšírenia je pevné vďaka verejnému kľúču v `manifest.json` (`key`). Súkromný kľúč neexistuje; pre Chrome Web Store sa použije kľúč obchodu a ID sa doplní do `apps/desktop/electron/lawoss-chrome-bridge.mjs`.

Testy: `node --test lawoss/chrome-extension/lib.test.mjs apps/desktop/electron/lawoss-chrome-bridge.test.mjs`.
