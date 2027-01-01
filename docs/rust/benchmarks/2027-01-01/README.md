# Meranie desktopu 1. januára 2027

[PR #851](https://github.com/Omni-Legal-Products/lawoss/pull/851) · [Meraná revízia d1b9a9f98](https://github.com/Omni-Legal-Products/lawoss/commit/d1b9a9f983a55bb02ab22a56ca8ecc7e72c71782) · [GitHub Actions](https://github.com/Omni-Legal-Products/lawoss/actions/runs/53119053284)

[Časy validácie](validation.csv) uvádzajú milisekundy pre všetkých desať prípadov vrátane samostatnej prípravy enginu na Macu. V izolovanom systéme macOS 15.7.7 ARM64 prešlo 10/10 prípadov, reštart, opätovné pripojenie priečinka, kontrola identifikátorov a odtlačkov súborov. Validácia trvala najviac 44,644 s pri pôvodnom limite 90 s. Test používal Electron so zostaveným rozhraním, syntetickým poskytovateľom, testovacou kľúčenkou a skutočným QEMU. Maximálna fyzická pamäť celého stromu bola 1 980 873 920 bajtov. Zo 5 644 vzoriek bolo 6 čiastočných. Najdlhšia medzera v rámci jedného spustenia bola 1 815 ms.

[Merania balíkov](packages.csv) obsahujú 6 samostatných behov lokálne podpísaných balíkov pre Mac a 10 behov pre Windows. Každý použil desať syntetických klientov, otvoril štyroch a vrátil sa k prvému. Na Macu označuje `exact` prepínanie klientov. Rozšírené scenáre zahŕňajú vyhľadávanie, OCR, analýzu rozloženia aj zošit so 150 000 pridanými bunkami. Limit je 2 000 000 000 bajtov. Ide o maximá z úplných vzoriek. Kratšie špičky medzi odbermi sa môžu stratiť.

V každom behu sa použil prvý pokus. Povinný `macOS gate` na určenom izolovanom Macu zostáva otvorený.

## Stav pri spracovaní dokumentu

Ukážka dvoch komponentov v Chromiu so zostavenými štýlmi a ilustračným nadpisom. Po jednom zvýraznení zostáva text čitateľný a presýpacie hodiny majú lokalizovaný popis.

![Stav relácie a čítanie dokumentu](activity.png)
