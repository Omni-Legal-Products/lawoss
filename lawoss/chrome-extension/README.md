# LAWOSS pre slovensko.sk (rozšírenie Chrome)

Bočný panel v Chrome pre ručnú prácu advokáta so schránkou slovensko.sk (lawoss #727, návrh 87 v koordinačnom repe).

- **Uložiť do prípadu:** súbor, ktorý advokát sám stiahne zo `*.slovensko.sk`, LAWOSS po výbere prípadu a potvrdení (cesta, veľkosť, SHA-256) skopíruje do priečinka na zatriedenie ako `IN-00N` s riadkom vo `VSTUPY.md`.
- **Pripraviť z prípadu:** advokát vyberie súbory v prípade, PDF môže podpísať v Chevron7 a LAWOSS otvorí priečinok vo Finderi. Do portálu ich nahrá sám.

## Hranice

- Oprávnenia len `downloads`, `nativeMessaging` a `sidePanel`. Žiadne `host_permissions`, content script ani `tabs`: rozšírenie stránku portálu nečíta, nemení ani neovláda (čl. 3 ods. 3 Všeobecných podmienok ÚPVS, automatizácia len cez integračné rozhrania s DIZ).
- Doručenky a úložné lehoty ostávajú tak, ako ich ukazuje portál. Doručenku potvrdzuje advokát; od nej (alebo po 15 dňoch úložnej lehoty) plynú lehoty (§ 32 ods. 5 zákona č. 305/2013 Z. z.).
- Agent LAWOSS k rozšíreniu ani k natívnemu hostiteľovi prístup nemá. Každý zápis potvrdzuje advokát v natívnom dialógu appky.

## Inštalácia (alfa, macOS)

1. V LAWOSS: Nastavenia > Integrácie > Rozšírenie Chrome pre slovensko.sk > Zapnúť. Appka zapíše manifest hostiteľa `sk.lawoss.slovensko_sk` do `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` len pre ID `mijokdkhlcagmgedbdkpbnlpfggnpbod`.
2. V Chrome: `chrome://extensions` > Režim pre vývojárov > Načítať rozbalené > priečinok `chrome-extension` (tlačidlo „Ukázať priečinok rozšírenia“ v appke).
3. Ikonou rozšírenia sa otvorí bočný panel vedľa portálu.

ID rozšírenia je pevné vďaka verejnému kľúču v `manifest.json` (`key`). Súkromný kľúč neexistuje; pre Chrome Web Store sa použije kľúč obchodu a ID sa doplní do `apps/desktop/electron/lawoss-chrome-bridge.mjs`.

Testy: `node --test lawoss/chrome-extension/lib.test.mjs apps/desktop/electron/lawoss-chrome-bridge.test.mjs`.
