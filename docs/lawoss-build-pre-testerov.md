# LAWOSS: návod pre alfa testerov

> [!IMPORTANT]
> Toto je alfa verzia LAWOSS na testovanie. Skúšajte ju na syntetických dátach alebo na kópii priečinka. Pozvaní alfa testeri používajú výlučne syntetické alebo verejné údaje.

Tento návod je pre právnikov, ktorí skúšajú alfu. Technické časti sú až na konci, v časti „Pre technických testerov“.

Ak vám pomáha vlastný AI agent, dajte mu [postup pre agenta testera](tester-agent.md). Pripraví samostatný testovací spis a koncept hlásenia.

## 1. Alfa, nie hotový produkt

- Appka sa môže zmeniť alebo spadnúť. Chyby sú očakávané a hlásenie je presne to, čo od vás chceme.
- Na skúšanie používajte syntetické dáta z časti 3. Ak skúšate priečinok s povolenými údajmi, použite jeho kópiu. Originál nechajte nedotknutý.
- Do appky nevkladajte klientske údaje, ktoré nesmiete poslať poskytovateľovi modelu. Text dokumentov, na ktoré sa pýtate, ide k poskytovateľovi, ktorého ste pripojili.
- Kľúč od poskytovateľa nevkladajte do rozhovoru, snímok obrazovky ani hlásení.

## 2. Stiahnutie appky

Osobný odkaz z pozvánky ponúka hotový inštalátor pre váš systém. Stačí prehliadač. Na Macu vyberte súbor DMG pre Apple Silicon, na Windowse inštalátor EXE pre x64 alebo ARM64. Odkaz si nechajte pre seba. Aktuálna alfa pre pozvaných testerov zo zdrojového commitu `70bf76b40` má na Macu verziu `0.2.1-alpha.57.g70bf76b` a na Windowse `0.2.1-alpha.58.g70bf76b`. Obsah appky je rovnaký, čísla sa líšia len poradím behov. Všetky tri inštalátory pochádzajú z alfa workflowov GitHub Actions. Zostava pre Mac je podpísaná a notarizovaná spoločnosťou Apple, inštalátory pre Windows sú bez podpisu vydavateľa. Oproti predchádzajúcej alfe `cd7fbc443` (Mac `0.2.1-alpha.56`, Windows `0.2.1-alpha.57`) sa zmenilo:

- **Originál vo Worde.** Dokument, ktorý nemáte otvorený v appke, asistent mení v kópii `.redlined.docx`. Ak by chcel zmeniť priamo originál, ukáže kartu **Zmeniť priamo originál?**. Pýta sa vždy, aj v režime YOLO. Po zamietnutí ostane originál bez zmeny a asistent pripraví kópiu alebo ju ponúkne. V alfe `cd7fbc443` zapísal v skúške dvakrát z ôsmich úprav do originálu.
- **Druhá úprava dokumentu.** Ďalšia kópia dostane voľné číslo a prvú neprepíše.
- **Kontrola zmluvy a dátum zákona.** Pri podpísanej zmluve sa asistent opýta na deň podpisu. Zmena s overeným paragrafom má v kópii komentár s dňom znenia a dňom kontroly. Komentár uvidí aj protistrana, ak jej kópiu pošlete.
- **Citácie.** Citovaná veta sa zvýrazní v odseku, na ktorý citácia odkazuje.
- **PDF.** Poznámky, formuláre a podpis píšu č, ľ, ť a ř správne.
- **Zmluvy a zákony.** Návrh zmeny neodreže začiatok sumy a porovnanie znení ukáže číslo odseku.
- **Úlohy a lehoty.** Termín úlohy napíšete celý z klávesnice, rok stačí dvomi číslicami. Lehota je označená za schválenú až po potvrdení jej dátumu.
- **Chat.** Po vrátení správy a reštarte appky už neostane prázdny.

Z alfy `cd7fbc443` ostáva:

- **Citácie so zdrojom.** Paragraf slovenského alebo českého zákona v odpovedi je odkaz. Kliknutie otvorí úradné znenie v pravom paneli so zvýraznenou citovanou vetou. Pod odpoveďou je zoznam **Citované zdroje** so stavom: text sedí, text nesedí, zdroj sa nenašiel alebo neoverené. „Text sedí“ potvrdzuje len to, že citovaný text v zdroji je.
- **Súdne rozhodnutia.** Rovnako sa otvoria aj slovenské rozhodnutia, ak máte v Integráciách nainštalovaný doplnok Judikaty SK. České rozhodnutia appka zatiaľ neotvorí.
- **Úrok z omeškania.** Výpočet robí appka podľa sadzieb ECB alebo ČNB, istinu, dátumy a sadzbu zmeníte priamo na karte. Slovenské omeškanie pred 1. 1. 2015 a české pred 1. 1. 2014 karta nepočíta.
- **Overenie firmy.** Po zadaní IČO sa appka opýta registrov, ktorých doplnky máte nainštalované. Register, ktorý neodpovedal, je označený ako neoverený. Dane potrebujú váš vlastný kľúč Finančnej správy, české insolvenčné konanie karta zatiaľ neoverí. Karta nenahrádza AML kontrolu.
- **Kontrola zmluvy.** Povedzte, koho zastupujete. Riziká dostanete na karte s návrhom znenia a protiargumentom, vybrané zmeny sa zapíšu do kópie Wordu ako sledované. Appka overuje len citáty, právny záver posúďte sami.
- **Štítok pri modeli.** Ku každému poskytovateľovi si poznačíte režim práce s údajmi klienta: vlastné zariadenie, zmluva s poskytovateľom alebo len so súhlasom klienta. Je to vaša poznámka, appka podľa nej nič neblokuje.
- **Rýchlosť a Mac.** Rýchlejšie sa načíta väčšia prax a dlhé dokumenty Word s poznámkami. Zmena veľkosti okna na Macu má nižšie špičky pamäte.

Z alfy `c5307a45a` ostáva:

- **Nový odsek vo Worde je sledovaná zmena.** Keď asistent doplní do zmluvy celý odsek, v kópii ho uvidíte ako vloženie s autorom LAWOSS AI a môžete ho prijať alebo odmietnuť. Po odmietnutí odseku na úplnom konci dokumentu môže ostať prázdny riadok.
- **Sumy v tabuľkách.** `966,09`, `3 087,27`, `12,5 %` aj `1 200,00 €` sú čísla, vzorec ich sčíta a tabuľka ich ukáže s desatinnou čiarkou. `1,234` sa číta ako 1,234, rovnako ako v slovenskom Exceli. IČO s medzerami ostane textom. Vo vzorci píšte desatinné číslo s bodkou, napríklad `=A1*1.2`.
- **Jazyk editorov.** Ponuky tabuľky sú v slovenskej appke po slovensky, v českej zatiaľ po anglicky. Načítanie dokumentu Word píše appka vo vašom jazyku.

Z alfy `a0b79ed45` ostáva:

- **Prehľadnejšie okno.** Nastavenia sú vľavo dole, stav nástrojov v spodnom riadku a tlačidlá dokumentu vedľa jeho karty. Doteraz boli tie isté veci v okne aj dvakrát. Jazyk zmeníte v Nastaveniach, nové okno otvoríte cez **Zobrazenie** vpravo hore.
- **Chat prípadu.** Pripojené nástroje sa už nespúšťajú stále dookola. Pri prepínaní prípadov toho istého klienta sa občas ešte spustia znova, odpoveď vtedy trvá o pár sekúnd dlhšie. V alfe 50 pre Mac sme namerali aj dve spustenia za sekundu.
- **Presunutý priečinok.** Keď appka nenájde priečinok klienta, chat hneď ponúkne tlačidlo **Nájsť presunutý priečinok**.
- **Nový dokument otvoríte rovno z chatu.** Pod odpoveďou, v ktorej asistent vytvoril súbor, je karta s tlačidlom **Otvoriť**. V chate prípadu sa už otvoria aj súbory, na ktoré odpoveď odkazuje.
- **Odkaz na stranu otvorí PDF na nej.** Kliknutie na odkaz, napríklad „Podklady, s. 3“, otvorí PDF na tretej strane. Model môže stranu vynechať alebo uviesť nesprávne, preto si dôležité tvrdenie pozrite v dokumente.
- **Úprava Wordu v kópii.** Dokument, ktorý nemáte otvorený v appke, asistent mení v kópii s koncovkou `.redlined.docx` a originál ostáva bez zmeny. Ak by chcel zmeniť priamo originál, ukáže kartu **Zmeniť priamo originál?**. Po zamietnutí ostane originál bez zmeny a asistent pripraví kópiu. Ak ju len ponúkne, napíšte mu, nech ju pripraví. Schválite dve karty, najprv vytvorenie kópie, potom zmenu v nej. Pri viacerých zmenách naraz ich môže byť viac. Autor sledovaných zmien je LAWOSS alebo LAWOSS AI, už nie „Eigenwelt Reviewer“.
- **Uloženie nechá dokument tak, ako bol.** Word aj tabuľka ostanú po uložení na tom istom mieste a funguje aj krok späť. Doteraz sa po každom uložení načítali od začiatku.
- **Podpísať v Chevron7.** Tlačidlo znova odovzdá PDF aj Chevron7 od verzie 1.40. Doteraz ho LAWOSS odmietol, lebo nepoznal nového vydavateľa. Certifikát a PIN zadávate v Chevron7.
- **Panel súborov sa obnovuje sám.** Súbor od asistenta alebo uložený z Wordu, Findera či Prieskumníka sa v paneli objaví do niekoľkých sekúnd. Ak nie, napíšte nám, či je priečinok na disku počítača, v iCloude, na Google Drive alebo na sieťovom disku.
- **Tabuľky.** Dátum s bodkami sa číta ako deň, mesiac, rok. Bunky z Excelu sa vložia aj s formátom čísla. Uloženie 2 000 vložených buniek trvalo v našom meraní 0,2 sekundy namiesto takmer 5.
- **Svižnejšia pri väčšej praxi.** Hľadanie naprieč 47 skúšobnými klientmi trvá 0,2 sekundy namiesto 1,1. Rýchlejšie sa otvárajú aj Dnes, prehľad klienta, zoznam chatov a staršie správy dlhých chatov.
- **Štart appky.** Keď sa časť LAWOSS na pozadí spúšťa dlhšie, appka na ňu počká až minútu.

Z alfy `04ced261f` ostáva:

- **Aktualizácia priamo v appke na Macu.** Od verzie `0.2.1-alpha.46` stiahnete a nainštalujete ďalšie verzie na karte **Aktualizácie**. Podrobnosti sú v časti 6.
- **Keď sa model odmlčí.** Ak model alebo spojenie uprostred odpovede minútu nič nepošle, chat to povie a ponúkne **Nadviazať znova**. Pri písaní dlhšieho dokumentu čaká päť minút. Beh sa sám nezastaví, rozhodujete vy. Hláška sa môže ukázať aj pri modeli, ktorý dlho premýšľa.
- **Dva prípady jedného klienta naraz.** Správy odoslané krátko po sebe do dvoch prípadov toho istého klienta na seba už nečakajú.
- **Rýchlejší začiatok chatu.** Model dostane na začiatku o 39 % kratšie pokyny. Podrobné postupy si načíta, až keď ich potrebuje.
- **Ľahšia appka pri viacerých klientoch.** Časť LAWOSS, ktorá beží na pozadí, potrebuje pri 47 skúšobných klientoch asi polovicu pamäte (230 namiesto 435 MB). Po bežnej odpovedi v chate appka znova nečíta celú prax. Zmenu súborov spravenú mimo appky preto počas odpovede ukáže až po návrate do okna alebo do 5 minút.
- **Rýchlejšie pridanie klientov v sprievodcovi.** 24 skúšobných klientov trvalo 4 sekundy namiesto 13.
- **Prehľadnejší výber poskytovateľa AI.** Navrchu sú bežní poskytovatelia, ostatných ukáže **Zobraziť všetkých poskytovateľov**. Poskytovateľa, ktorého ste pridali sami, znova upravíte aj odpojíte.
- **Oprava úpravy Wordu.** Úprava dokumentu Word už neskončí chybou pri klientovi, ktorého ste založili z panela LAWOSS vo Worde. V chate prípadu asistent hľadá dokument najprv v priečinku prípadu.
- **Obsah spisu a PDF.** Obsah spisu sa po práci asistenta obnoví sám. Odkaz na stranu v ňom, napríklad „s. 4“, prepne aj už otvorené PDF.
- **Prípady v ľavom paneli.** Položka už nezmizne, keď sa zoznam klientov chvíľu nenačíta.
- **Sťahovať automaticky.** Voľba na karte Aktualizácie od tejto verzie stiahne aj novú verziu, ktorú appka nájde na pozadí. Predvolene je vypnutá.

Z alfy `016f2cb86` ostáva:

- **Kratšie prvé nastavenie.** Sprievodca má päť krokov: Kancelária, Dokumenty, Toto sme našli, AI asistent a Pripravené. Režim agenta je súčasťou kroku AI asistent. Na overenie modelu nečakáte a dá sa pokračovať aj bez AI.
- **Cesta nového klienta a mapa priečinka.** Prehľad klienta začína krokmi Priečinok, Prípady a Spracovanie. Pod nimi mapa ukazuje podpriečinky, druhy dokumentov, pribúdanie po mesiacoch a posledné dokumenty. Kliknutie na podpriečinok ju zúži. Druh dokumentu sa určuje podľa názvu súboru, nie z obsahu.
- **Obsah spisu podľa dátumu listiny.** Stránka prípadu radí dokumenty podľa dátumu listiny a pri každom ukazuje, odkiaľ dátum je. ✓ má len dátum overený človekom, rozpor má štítok **Overiť dátum**. Ak záznam uvádza stranu PDF, tlačidlo **s. 4** otvorí dokument na nej.
- **Prípad do pamäte jednou kartou.** Nové záznamy prípadu schválite naraz na karte **Založiť prípad do pamäte?**. Celý text je v Podrobnostiach. Po zamietnutí sa nezapíše nič.
- **Prehľadnejšie Nastavenia.** Pole **Čo chcete nastaviť?** hľadá aj v konkrétnych voľbách a bez diakritiky. Navrchu je stav modelu, registrov, údajov advokáta a úkonov agenta. Oprávnenia sa volajú **Prístup k priečinkom**, Personalizácia **Kancelária a štýl** a Prispôsobenie **Zobrazenie**.
- **Bežné otvorenie na Macu.** Appka je notarizovaná, prvé spustenie už netreba povoľovať v časti Súkromie a bezpečnosť.
- **Zamietnutie zastaví chat natrvalo.** Keď na karte zvolíte Zamietnuť, asistent po reštarte appky sám nepokračuje. Pokračuje až po vašej ďalšej správe.
- **Doplnok Office na Macu.** Ak macOS nepustí LAWOSS k údajom Wordu, Excelu alebo PowerPointu, appka ukáže postup s tlačidlami **Otvoriť nastavenia macOS** a **Skúsiť znova**.
- **Datové schránky (CZ): bezpečnejšie priradenie.** Uloženie jedným klikom sa ponúkne, len keď spisová značka sedí práve na jeden prípad. Bez zhody ostane klient aj prípad nevybraný. Aktualizácia znova overí doručenie starších odoslaných správ. Na skutočnej schránke to skúšané nebolo.
- **Rýchlejší prehľad kancelárie a štart.** Pri viacerých klientoch sa prehľad obnovuje rýchlejšie a appka pri štarte načíta menej kódu. Na Windowse appka počká na súbor, ktorý je krátko zamknutý iným programom.

Z alfy `530ad41ff` ostáva:

- **oMLX na Macu automaticky.** Na Macu s Apple Silicon LAWOSS nájde bežiaci [oMLX](https://github.com/jundot/omlx) sám, rovnako ako Ollamu: jeho modely sa objavia v zozname modelov bez nastavovania. Port a kľúč API si prečíta z nastavení oMLX. oMLX na inom počítači pridáte v **Poskytovatelia AI → Lokálny model → oMLX**. Modely MLX bývajú na Apple Silicon rýchlejšie než modely Ollamy. Model beží lokálne v oMLX.
- **Chevron7 priamo v LAWOSS.** V **Nastaveniach → Integrácie** má karta Chevron7 prepínače **Chevron7 pre asistenta** a **Len overovanie**. Asistent potom v rozhovore overí podpisy v PDF (KEP a kvalifikovaná pečiatka) a súlad s PDF/A a výsledok ukáže ako kartu LAWOSS. Pri prepínači Len overovanie asistent nič nepodpisuje. Asistent pracuje len s priečinkom otvoreného klienta. Akcia **Podpísať v Chevron7** pri PDF už nehlási, že inštalácia nepodporuje podpisovanie. Podpis potvrdzujete priamo v Chevron7 (certifikát a PIN), LAWOSS nezobrazuje vlastný dialóg. Podpísaná kópia sa uloží vedľa originálu, originál ostáva. Keď o podpis požiada asistent, karta v rozhovore ukazuje priebeh (pripravené, potvrdiť v Chevron7, uložené, overené) a po overení podpísanej kópie príde systémová notifikácia. Potrebujete Chevron7 1.36 alebo novší.
- **Zmenu karty klienta schvaľujete kartou.** Keď asistent overí klienta v registri a navrhne zmenu karty klienta, ukáže kartu **Zapísať zmeny do karty klienta?** s riadkami „pôvodná → nová“. Môžete ju zamietnuť, upraviť alebo povoliť raz. Karta sa ukáže vždy, aj keď máte povolené všetky akcie. Asistent už nežiada, aby ste súhlas napísali. Ak sa karta klienta medzitým zmenila, zmena sa neprepíše.
- **Tlačidlá ďalších krokov a krátky formulár.** Pod odpoveďou môžu byť tlačidlá s ďalšími krokmi a namiesto viacerých otázok v texte môže asistent ukázať krátky formulár. Tlačidlo aj formulár len vložia text do poľa správy, odoslanie ostáva na vás. Aktívne sú len pri poslednej odpovedi.
- **Datové schránky (CZ): odosielanie a pošta.** Nová správa, odpoveď a preposlanie priamo z pošty, vyhľadanie príjemcu v zozname orgánov verejnej moci a podnikateľov (OVM, PFO), PDF doručenky s náhľadom a ukladaním k správe a šifrované koncepty rozpísaných správ. Prílohy majú náhľad v pravom paneli. Správu možno uložiť do spisu alebo do priečinka klienta. Alfa sa naďalej pripája len k testovaciemu prostrediu ISDS (czebox.cz).
- **Komentáre: priamy skok podľa citácie.** Keď do vyhľadávania napíšete citáciu, napríklad `§ 2910 OZ` alebo `§ 420 OZ SK`, Komentáre ponúknu priamy skok na komentár k tomuto ustanoveniu podľa rejstříku (české aj slovenské zákony). Asistent vie citáciu rozlíšiť rovnako. Rejstřík sa sťahuje z verejnej stránky autora komentárov a appka ho drží v lokálnej cache.
- **Návrh prípadov pomocou AI.** V Prehľade klienta tlačidlo **Navrhnúť prípady pomocou AI** ukáže krátke potvrdenie a po **Spustiť návrh** otvorí rozhovor, v ktorom model prečíta obsah priečinka a navrhne prípady. Staré karty prípadov z automatického čítania posúdi tiež a vyradí ich len na váš pokyn v rozhovore: kartu presunie do `.lawoss/vyradene-karty/`, nič nemaže. Karty `matter.md` ručne neupravujete. Potom v Prehľade **Skontrolovať návrh prípadov** ukáže, kam pôjdu dokumenty; bez vášho potvrdenia sa nič nepresunie.
- **Pripojenie priečinka prípady len navrhne.** Prípady z dokumentov sa už nezaevidujú samé, zaeviduje ich advokát. Tematické a číslované priečinky klienta (napríklad „1 - Zmluvy“, „2 - Corporate“) nie sú predvolene prípady. Priečinok s kartou prípadu ponúkne pripojiť prípad alebo nadradeného klienta namiesto všeobecnej chyby.
- **Usporiadanie v dvoch krokoch.** Náhľad usporiadania najprv ukáže prípady a až potom priečinky, súbory a presuny OKF.
- **Vizitka klienta.** Prehľad klienta ukazuje IČO, sídlo, kto koná a kontakt. Pri právnickej osobe je hlavným údajom obchodné meno z registra a overenie v ORSR a RPO je jeden štítok s dátumom.
- **Komentáre k zákonom.** Nová stránka **Komentáre** s policou a čítačkou. Vyhľadávanie beží lokálne. Znenie paragrafu sa porovná s primárnym prameňom: pri zhode ukáže pečať overenia, pri rozdiele zvýraznené zmeny a časovú os. Odkazy na § v texte fungujú, stĺpce sa dajú rozťahovať a pri Komentároch sa zobrazí počet nových a aktualizovaných komentárov. Komentár sa dá pripnúť na policu a asistent ho vie použiť v rozhovore.
- **Datové schránky (CZ).** Pošta datových schránok s tromi panelmi, šifrovanou lokálnou cache a návrhom priradenia správy k spisu. Alfa sa pripája len k testovaciemu prostrediu ISDS (czebox.cz). Pri českej praxi je v ľavom paneli natrvalo (dá sa vypnúť), pri slovenskej až po zapnutí v karte Datové schránky.
- **Schránka slovensko.sk (SK), len na čítanie.** V Nastaveniach → Integrácie je karta schránky slovensko.sk a v hlavičke spisu tlačidlo s doručenými správami a importom do spisu. Alfa sa pripája len k testovaciemu prostrediu UPVS FIX. Súbory stiahnuté zo slovensko.sk v Safari sa na Macu dajú uložiť do spisu z karty spisu a pre Chrome na macOS aj Windows je rozšírenie **LAWOSS pre slovensko.sk**. Vstavaný prehliadač appky slovensko.sk zámerne blokuje, aby asistent nemohol potvrdiť doručenku; schránku otvárajte v Safari alebo Chrome.
- **Podpis PDF na Windowse cez Autogram.** Pri PDF v prípade pribudla akcia **Podpísať v Autograme** (eID a PIN v Autograme). Podpísaná kópia sa uloží ako `<názov>_signed.pdf`, originál ostáva.
- **Integrácie na jedno ťuknutie.** Integrácie sa otvárajú na LAWOSS Marketplace s dlaždicami nástrojov kancelárie hore (Chevron7, Autogram, Datové schránky, slovensko.sk, Komentáre, Google Workspace). Doplnok sa inštaluje jedným tlačidlom a jedným potvrdením.
- **Plynulejšie otvorenie stránky Pamäť.**
- **Nová stránka Pamäť.** V bočnom paneli bežného režimu, pod Lehotami a úlohami, ukazuje, čo LAWOSS o vašej praxi vie: pamäť kancelárie (pravidlá, poučenia, právne pramene), pamäť klientov a pamäť ich prípadov, kto záznam overil a posledné zápisy. Stránka len číta. Nič nezapisuje ani nemaže a údaje klientov a prípadov ostávajú tam, kde boli. Lehoty, úlohy a stav veci na nej zámerne nie sú, tie nájdete v Dnes, Lehotách a úlohách a na karte prípadu.
- **Rýchlejšie otvorenie klienta.** Engine načíta svoje doplnky spolu v piatich balíkoch namiesto približne 36 samostatných, takže príprava klienta alebo prípadu pri prvom otvorení by mala trvať kratšie.
- **Vyčerpaný limit predplatného ChatGPT** appka hlási kartou „Dosiahnutý limit spotreby“ s tlačidlom Poskytovatelia AI. Doteraz písala, že model požiadavku odmietol.
- **Veľké výsledky konektorov bez otázky na externý priečinok.** Keď konektor (napríklad Slov-Lex) vráti veľký výsledok, asistent ho prečíta bez opakovanej otázky na prístup mimo priečinka klienta. Vaše vlastné pravidlá pre externé priečinky majú naďalej prednosť.
- **Nový prípad dostane hneď `BRAIN.md` a `memory/`.** Prípad založený sprievodcom alebo z chatu má súbory pamäte spisu od začiatku. Prípady založené staršou alfou ich nedostanú automaticky; na skúšku založte nový prípad.
- **OZ 2027 v slovenskom Marketplace na prvom mieste.** Skill OZ 2027 má v slovenskej sekcii LAWOSS Marketplace označenie Vybrané.
- **Nový skill OZ 2027 v LAWOSS Marketplace.** Skill **OZ 2027 · porovnanie a použiteľné právo** (verzia 0.2.2 alebo novšia, LAWOSS Marketplace v0.3.5) porovná slovenskú úpravu podľa doterajšieho Občianskeho zákonníka a nového OZ (č. 260/2026 Z. z., účinnosť od 1. 7. 2027). Má dva režimy. **A** porovná inštitút aj bez prípadu: znenia, rozdiely a praktický dopad. **B** pri konkrétnej zmluve alebo udalosti určí, ktorá úprava sa použije a za akých podmienok, a uvedie chýbajúce údaje. Výsledok sa zobrazí ako report LAWOSS so závermi, párovými zneniami a prameňmi a dá sa uložiť a znova otvoriť. Skill potrebuje nainštalovaný a zapnutý konektor **Slov-Lex** z LAWOSS Marketplace (**Nastavenia → Integrácie**). Ak je Slov-Lex vypnutý, skill overí znenie na oficiálnom webe Slov-Lex a v prameňoch ho označí ako náhradný zdroj. Report nie je právne stanovisko, znenia a závery si overte.
- **Základ LegalWork v0.3.26.** Appka prevzala opravy a vylepšenia upstreamu od v0.3.10: rýchlejší štart a načítanie dlhých rozhovorov, chybové karty s možnosťou opakovania v rozhovore, návrhy ďalších otázok, prílohy z projektu a PDF do 1 GiB. Back Office, evidencia času, žiadosti a podpora z upstreamu sú v LAWOSS skryté. Spisy ostávajú v priečinku klienta.

Z alfy `e82e30787` ostáva:

- **Anthropic sa pripája len API kľúčom.** Prihlásenie predplatným Claude Pro/Max appka už neponúka, lebo podmienky Anthropic ho aplikáciám tretích strán nedovoľujú. Kľúč vytvoríte v Claude Console. Predplatné Claude Max, Ultra alebo Team zahŕňa mesačné API kredity, ktoré sa čerpajú kľúčom z prepojenej Console organizácie. Ak ste sa predtým prihlásili predplatným, pripojte Anthropic znova kľúčom.

Z alfy `aa38d1db0` ostáva:

- **Zápis do pamäte obnoví aj prehľady.** Keď schválite zápis do pamäte prípadu alebo kancelárie, appka v tom istom kroku obnoví aj `index.md`, `log.md` a `_STATUS.md`. Karta schválenia ukazuje, ktoré z týchto súborov sa zmenia.
- **Bezpečnejšia pamäť kancelárie.** Pamäť kancelárie spoľahlivejšie odmietne osobné údaje klienta, aj keď sú zamaskované neviditeľnými alebo podobne vyzerajúcimi znakmi. Text z pamäte už v prehľadoch nevytvorí odkaz ani nadpis. Jurisdikcia prípadu sa berie len z hlavičky karty. Priečinok `Office/` alebo `_kancelaria/` je kanceláriou len vtedy, keď obsahuje `okf.config` alebo `memory/`.
- **LAWOSS Marketplace:** Judikáty 1.3.1 vyhľadávajú aj rozhodnutia Najvyššieho správneho súdu SR podľa ustanovenia zákona, Slov-Lex 1.1.6.

Z alfy `426965eb5` ostáva:

- **Označenie obsahu vytvoreného AI (AI Act, čl. 50 ods. 2).** Nový dokument Word alebo Markdown, ktorý vytvorí asistent, nesie strojovo čitateľné označenie v metadátach. V texte dokumentu sa nič nemení. Podrobnosti sú v [dokumente o označovaní](lawoss-ai-oznacovanie-obsahu.md).

Z alfy `0efbdd928` ostáva:

- **Pamäť kancelárie len s vaším schválením.** Pravidlo, poučenie alebo právny prameň z prípadu klienta asistent do pamäte kancelárie iba navrhne. Zapíše sa až po vašom schválení na karte. Karta sa zobrazí vždy, aj keď ste asistentovi povolili všetky akcie. Meno schvaľujúceho berie appka z vášho profilu.
- **Prehľad klienta** ukazuje **Údaje o klientovi** z karty klienta (typ osoby, krajina, IČO, adresa, kto koná, kontakt, stav overenia). Údaje môžete doplniť ručne a tlačidlom **Overiť v registri** pripraviť overenie v chate klienta. Kartu zmení asistent až po vašom schválení.
- **Karty prípadov podľa druhu veci.** Karta nepredpokladá spor ani sumu. Prázdny prípad má štítok **Zatiaľ nespracované** a na svojej stránke výzvu **Spracovať prípad**. Otvorené úlohy sú v jednom zozname, aj bez termínu.
- **Zaevidovanie prípadov z pripojeného priečinka** už ticho nezlyhá a prípad sa v zozname neukáže dvakrát. Karta prípadu vznikne priamo v jeho priečinku a nesie jazyk a jurisdikciu praxe.
- **Kataster nehnuteľností SR** v LAWOSS Marketplace, kategória Slovensko. Vyžaduje lokálny príkaz `uvx`.

- **macOS s Apple Silicon (arm64).** Otvorte súbor `.dmg` a pretiahnite LAWOSS do priečinka Aplikácie. Potom ho odtiaľ otvorte a potvrďte, že chcete otvoriť appku stiahnutú z internetu. Zostava z pozvánky je podpísaná a notarizovaná spoločnosťou Apple, povolenie v časti Súkromie a bezpečnosť už netreba. Ak ju macOS predsa zablokuje, neobchádzajte to a napíšte nám. Pri prechode zo staršej alfy sa macOS môže raz opýtať na prístup ku Kľúčenke, lebo sa zmenil podpis appky.
- **Windows x64 a ARM64.** V **Nastaveniach → Systém → Informácie** skontrolujte typ systému a stiahnite príslušný inštalátor `.exe`. Ak SmartScreen zobrazí varovanie pri inštalátore z vašej pozvánky, zvoľte **Ďalšie informácie → Spustiť aj tak**. Ak počítač spravuje organizácia a táto možnosť chýba, obráťte sa na jej správcu. Podrobný postup je v [návode na inštaláciu a aktualizácie pre Windows](lawoss-d1-zabalena-appka-2026-10-05.md#windows-inštalácia-a-aktualizácie-pre-testerov).

Pri prvom otvorení vyberte testovací priečinok. Ak si systém vypýta prístup k jeho súborom, potvrďte ho. Prístup k mikrofónu alebo k nahrávaniu obrazovky povoľujte pri použití funkcie, ktorá ho potrebuje.

Verziu appky nájdete v Nastaveniach, v časti Aktualizácie. Uveďte ju pri každom hlásení chyby.

Technickí testeri si overujú presný balíček podľa časti „Overenie konkrétneho desktop balíčka“ nižšie.

## 3. Syntetické dáta na skúšanie

Syntetické dáta sú vymyslené kancelárie, klienti a veci. Nie sú v nich skutoční ľudia ani skutočné spisy. Terminál ani žiadne príkazy na to nepotrebujete.

### Slovenská kancelária

1. Otvorte [SYNTHETIC_DATA.md](../SYNTHETIC_DATA.md) a kliknite na odkaz „Complete dataset ZIP“. Stiahne sa jeden súbor ZIP (asi 164 MB).
2. Dvojklikom ho rozbaľte do **nového, prázdneho priečinka**. Rozbalené dáta sú vaša skúšobná kópia. Ak ju pokazíte, zmažte priečinok a rozbaľte balík znova.
3. V rozbalenom balíku otvorte **jeden priečinok klienta** (nie celú kancelársku zložku):
   - na skúšku pripojenia a usporiadania: jeden klient v `01_Neusporiadana_kancelaria`,
   - na skúšku už usporiadanej kancelárie: jeden klient v `02_OKF_kancelaria/Klienti`.
4. Nikdy nepripájajte celú zložku kancelárie ani koreň balíka (`LAWOSS-SK-synthetic-v1`). Najmä nikdy nepripájajte priečinok `ground-truth/`. Obsahuje správne odpovede a skúška by bola nepoužiteľná.
5. Dátumy úloh a lehôt v dátach sú pevne nastavené na október 2026. Niektoré úlohy sa preto môžu ukázať ako po lehote. To je v poriadku a očakávané, nie je to chyba.

Kontrolný súčet balíka a posun dátumov k dnešku sú pre technických testerov. Nájdete ich nižšie v časti „Syntetické dáta: kontrolný súčet a posun dátumov“.

### Česká sada

Česká syntetická sada pre technických testerov je v repozitári v `lawoss/testing/fixtures/cz-workflow-derived-v1`.

## 4. Pripojenie modelu

Cesty 1 a 3 v ďalšej časti potrebujú pripojený model. Pripojte ho ešte pred nimi. Pripojíte ho v Nastaveniach, v časti Poskytovatelia AI, a potom ho vyberiete dole v okne rozhovoru.

- **Odporúčané:** predplatné ChatGPT. Po prihlásení funguje bez vlastného API kľúča.
- **Známy problém:** Gemini cez OpenRouter môže zlyhať. Ak odpoveď nepríde alebo skončí chybou, skúste iný model alebo iného poskytovateľa a chybu nám nahláste.

Ďalšie možnosti a podrobnosti sú v časti „Výber modelu a jazyk“ nižšie a v [D1](lawoss-d1-zabalena-appka-2026-10-05.md#ako-pripojiť-model-pre-testerov).

## 5. Čo skúšať

Najprv pripojte model (časť 4). Potom prejdite tieto tri cesty. Pri každej si poznačte, čo ste čakali a čo sa stalo.

### Cesta 1: pripojiť priečinok a usporiadať ho

1. Vyberte **jeden priečinok klienta** v `01_Neusporiadana_kancelaria`. Nepripájajte celú kanceláriu.
2. Pripojte ho ako skúšobný klon (Klienti a veci → Pripojiť existujúci priečinok klienta).
3. Spustite roztriedenie dokumentov a skontrolujte návrh.
4. Potvrďte roztriedenie. Potom ho skúste vrátiť.

Podrobný postup je v [D1, časť Klienti, veci a skilly](lawoss-d1-zabalena-appka-2026-10-05.md#klienti-veci-a-skilly-pre-testerov).

### Cesta 2: Dnes a Klienti a veci

1. Pripojte rovnakým postupom jeden priečinok klienta z `02_OKF_kancelaria/Klienti`.
2. V pohľade **Dnes** pozrite lehoty a úlohy. Dátumy sú z októbra 2026, takže niektoré môžu byť po lehote. To je očakávané. Sedia s kartami vecí?
3. V pohľade **Klienti a veci** otvorte klienta a jeho vec. Je tam to, čo čakáte?
4. V prehľade klienta skontrolujte **Údaje o klientovi**. Doplňte jedno chýbajúce pole a overte, že sa uložilo. Tlačidlom **Overiť v registri** pripravte overenie v chate a zmenu karty schváľte alebo odmietnite.
5. Karty prípadov porovnajte s druhom veci. Pri veci, ktorá nie je spor, karta nemá ukazovať protistranu, súd ani sumu.

### Cesta 3: otázka nad PDF a e-mailom (EML)

1. Vyberte vec a v nej jedno PDF a jeden e-mail vo formáte EML.
2. Opýtajte sa na konkrétnu vec z dokumentu, napríklad na sumu, dátum alebo strany zmluvy.
3. Skontrolujte, či odpoveď sedí s dokumentom a či ukazuje, z ktorého dokumentu je. Odpovede nie sú právne stanovisko a overujete ich vy.

### Skúška na Windows

Inštalátory pre Windows tím overil zatiaľ len automatickými testami balenia a spustenia v GitHub Actions. Ručná skúška na skutočnom Windows je otvorená. Ak skúšate na Windows, prejdite tieto kroky a v Nastaveniach porovnajte verziu a commit s touto stránkou.

| Krok | Čo má tester vidieť |
|---|---|
| Overte architektúru počítača a SHA-256 inštalátora. Spustite ho na čistom testovacom profile. | Aplikácia sa otvorí, zobrazí svoju verziu a dovolí pripojiť syntetického klienta. V PowerShelli získate odtlačok príkazom `Get-FileHash -Algorithm SHA256 "cesta-k-instalatoru.exe"`. |
| Prejdite tri cesty z časti 5 a kontroly pilotnej zostavy nižšie. | Prípady, premenovanie, model, Fast a použité registre zodpovedajú zvolenému klientovi a chatu. |
| Otvorte nepodpísané PDF a kópiu s dvoma podpismi. Prepnite nástroje čítačky, rozšírte panel a vráťte sa do chatu. | Pri podpísanom PDF sa zobrazia obe osoby. Pri origináli sa zobrazí výsledok bez podpisu. Podpisovanie cez Chevron7 je dostupné na macOS. |
| Na x64 vyskúšajte aj spracovanie série syntetických spisov ISIR vrátane tretieho. | Zaznamenajte, pri ktorom spise sa spracovanie dokončilo alebo zastavilo. Známe pozorovanie a výsledky podľa architektúry sú v [issue 384](https://github.com/Omni-Legal-Products/lawoss/issues/384#issuecomment-7162641392). |
| Úplne ukončite LAWOSS, otvorte ho znova a potom vyskúšajte aktualizáciu na kópii staršieho testovacieho profilu. | Po reštarte ostávajú dostupné klient, prípad, názov aj dokumenty. Zaznamenajte osobitne výsledok čistej inštalácie a aktualizácie. |

Do hlásenia uveďte **Windows a architektúru, verziu, commit, SHA-256, výsledok každého kroku a prípadný blokátor**. Pri chybe pridajte prvý neúspešný krok, očakávaný a skutočný výsledok a snímku zo syntetického spisu.

### Kontroly pilotnej zostavy

Tieto kontroly patria k zostave s úpravami z 25. a 26. novembra 2026 a s kontrolou podpisov v náhľade PDF. Obsahuje ich alfa z osobnej pozvánky zo zdrojového commitu `70bf76b40` aj predchádzajúce `cd7fbc443`, `c5307a45a`, `a0b79ed45`, `04ced261f`, `016f2cb86`, `530ad41ff`, `b6716b6a2`, `dae6938c0`, `2ca0534e7`, `e82e30787`, `aa38d1db0`, `426965eb5`, `0efbdd928`, `99e0aa593`, `bd7737a99`, `f12658d76` a `a780d001c`. Staršia alfa `0.2.1-alpha.20.g875852c` ich nemá. Zapíšte verziu, pri vlastnom builde aj commit. Vyberte si riadok, ktorý skúšate. Podrobné návody k ovládaniu sú v [slovenčine](../lawoss/user-guide/sk/index.md) aj [češtine](../lawoss/user-guide/cs/index.md).

| Čo vyskúšať na syntetických údajoch | Podľa čoho posúdiť výsledok |
| --- | --- |
| V nastaveniach AI vyberte predplatné ChatGPT. Vráťte sa späť počas prihlasovania, potom ho spustite znova. | Prvý pokus skončí. Jeho oneskorená odpoveď nesmie ohlásiť úspech druhého pokusu. Po dokončení prihlásenia vyberte model a vyžiadajte si krátku odpoveď. |
| V dvoch chatoch vyberte rovnaký základný model a rovnakú úroveň uvažovania. V prvom zapnite blesk **Fast**, prepnite na druhý a späť. Nakoniec Fast vypnite. | Mení sa rýchlosť prvého chatu. Výber modelu, úroveň uvažovania a druhý chat zostanú podľa vašej voľby. Blesk sa zobrazí len pri modeli predplatného s dostupným prednostným spracovaním. |
| V prehľade prípadu stlačte ceruzku vedľa názvu. Vyskúšajte zrušenie aj uloženie nového názvu. Otvorte ten istý prípad znova. | Uložený názov sa zobrazí pri správnom prípade. Skontrolujte pôvodnú cestu k priečinku, jeho dokumenty a súrodenecký prípad. |
| V **Integráciách** prejdite dostupné a nainštalované pripojenia, Marketplace, Google Workspace a dostupné nástroje kancelárie. V Marketplace vyhľadajte OKF a prepnite filtre. | Zoznam zodpovedá filtru. Pri OKF vidíte počet dostupných skillov z piatich alebo informáciu, že stav ešte nebol overený. Zápis pribalených kópií skúšajte iba v skúšobnom priečinku. Zápis nahradí tamojšie rovnomenné skilly. |
| Otvorte **Pridať vlastné MCP** a zrušte formulár pred uložením. V **Nastavenia → Skills** importujte miestny skúšobný balík po kontrole náhľadu. Pri Google Workspace skontrolujte stav inštalácie skillu a spustite `gog auth list --check` na vlastnom testovacom počítači. | Po zrušení nepribudne konektor. Importovaný skill sa objaví v knižnici. Voľby ChatGPT a Claude prehľadávajú miestne balíky. Stav účtu Google zistíte cez gog aj vtedy, keď už je jeho skill nainštalovaný. Do hlásenia stačí stav bez adresy účtu. |
| Nechajte agenta použiť podporovaný register na konkrétnu verejnú otázku. V kontrolovanej skúške použite aj pripojenie, ktoré vráti chybu. Ak asistent zadá podúlohu, otvorte jej chat. | Pri úspešnom kroku uvidíte použitý register pri ikone knihy, pri chybe **Neúspešné volanie zdroja** s názvom registra. Samotná zmienka v odpovedi nesmie vytvoriť štítok. Podúloha ukáže **Úloha od asistenta LAWOSS** a rozbaliteľné **Zobraziť zadanie**. |

**Ponuka modelov.** Zoznam, ktorý poskytne pripojený účet ChatGPT, má prednosť aj pri jedinom alebo novom modeli. Pri vstavanom katalógu bez údajov účtu má táto verzia náhradnú ponuku desiatich základných modelov. Engine 2.1.4 nový zoznam predplatného samostatne nesťahuje. Pri použití náhradného zoznamu sa ďalšie modely doplnia aktualizáciou LAWOSS. Režimy Fast sa do tohto počtu nezarátavajú. Výsledok pre konkrétny účet zaznamenajte podľa skutočnej odpovede modelu. Technickú skúšku s dvoma rôznymi ponukami účtov pokrýva [test enginu](../apps/server/src/lawoss/chatgpt-native-models.released.test.ts).

#### Kontrola podpisov PDF

Otvorte skúšobné PDF cez **Súbory** klienta. Na čítanie údajov o podpisoch nepotrebujete vlastný certifikát, model ani Chevron7. Agent môže štyri referenčné súbory pripraviť príkazom uvedeným nižšie.

| Vstup | Očakávaný výsledok nad stranou PDF |
| --- | --- |
| `01-original.pdf` | **V PDF sa nenašiel elektronický podpis**. |
| `02-empty-fields.pdf` | **V PDF sa nenašiel elektronický podpis**. Rozbalením zistíte počet dvoch prázdnych podpisových polí. |
| `03-one-signature.pdf` | **Elektronické podpisy (1)**. Rozbaľte údaje prvého podpisu a porovnajte osobu s označením LAWOSS Test Pilot-A. Druhé pole je ešte prázdne. |
| `04-two-signatures.pdf` | **Elektronické podpisy (2)**. V detaile vidíte Pilot-A aj Pilot-B. Porovnajte aj vydavateľa certifikátu, ak je k podpisu priradený. Dôveryhodnosť a kvalifikovanosť vyžadujú osobitnú validáciu. |
| Poškodená skúšobná kópia podpísaného súboru | Očakávajte neúplný výsledok, chybu kontroly alebo chybu náhľadu. Poškodenie sa nesmie vyhodnotiť ako potvrdená neprítomnosť podpisu. |
| Rovnaký názov PDF v dvoch klientoch | V prvom použite nepodpísaný originál, v druhom kópiu s dvomi podpismi. Otvorte ich postupne a prepnite sa späť. Počet a osoby musia zakaždým zodpovedať otvorenému súboru. |

Pri otvorenom chate rozšírte čítačku PDF a vráťte ju späť. Skontrolujte meno súboru, zlaté pero Chevron7 na Macu a ponuku súboru pod tromi bodkami. V desktope zobrazte **Nástroje PDF**, zmeňte zväčšenie a otvorte náhľad tlače. Rozbaľte podpisy, porovnajte osoby v detaile a klávesom Escape sa vráťte k dokumentu. Vyskúšajte tiež úzky panel a svetlý motív. Na obrazovke Dnes zväčšite okno za šírku stĺpca s kartami a skontrolujte plynulé pozadie za pozdravom.

Na prípravu sady spustite z koreňa zdrojového repozitára nasledujúci príkaz. Nahraďte posledný argument cestou do pracovnej kópie testovacieho klienta. Nástroj `uv` pri prvom behu potrebuje prístup k závislostiam. Vypíše názov nového priečinka `LAWOSS-PDF-…` so štyrmi súbormi. Pre poškodený variant vytvorte ďalšiu kópiu a skráťte ju na prvých desať bajtov.

```sh
uv --no-config run --no-project lawoss/testing/tester/signature_samples.py --output "<priečinok syntetického prípadu>"
```

**Podpis cez Chevron7 na Macu s Apple Silicon.** Pri lokálnom PDF zvoľte **Podpísať v Chevron7**. Najprv zrušte potvrdenie konkrétneho súboru. Potom skúste podpis na syntetickej kópii schváliť, certifikát a PIN zadajte v Chevron7. Otvorte výsledné PDF a porovnajte počet podpisov s originálom. Pri súbore z iného klienta prvá akcia iba otvorí PDF v zdrojovom klientovi. Až tam možno spustiť podpis. Bez kompatibilnej inštalácie alebo testovacieho certifikátu zaznamenajte prekážku. Skutočný podpis cez Chevron7 potvrdil používateľ na svojom Macu. Kontrolu konkrétneho nového buildu a validáciu podpisu zapisujte osobitne.

## 6. Aktualizácie

O novej alfe vám pošleme e-mail.

- **Mac s verziou `0.2.1-alpha.46` alebo novšou:** otvorte **Nastavenia → Aktualizácie**, zvoľte **Skontrolovať teraz**, potom **Stiahnuť** (asi 700 MB) a po stiahnutí **Nainštalovať a reštartovať**. Predtým dokončite rozrobené úlohy, reštart ich preruší. Klienti, prípady, nastavenia aj prihlásenie k AI majú ostať.
- **Mac so staršou alfou:** novú verziu nainštalujte ručne z osobného odkazu v pozvánke. Appka ju môže ponúknuť tiež, ale inštalácia z nej neprejde, lebo staršie alfy majú iný podpis.
- **Windows:** otvorte znova svoj osobný odkaz z pozvánky, skontrolujte, že ponúka oznámenú verziu pre váš systém, a spustite nový inštalátor cez starú verziu. Ponuku aktualizácie priamo v appke na Windowse zatiaľ nepoužívajte.

## 7. Kam hlásiť chyby

Chybu, nápad alebo otázku nahláste jedným z týchto spôsobov:

- **priamo v appke:** tlačidlo **Nahlásiť chybu alebo nápad** dole v bočnom paneli alebo menu **Pomocník → Nahlásiť chybu alebo nápad…** (funguje aj počas prvého nastavenia). Verziu a systém appka doplní sama. Voliteľne priloží snímku okna a technickú diagnostiku bez hesiel, kľúčov, e-mailov a názvov priečinkov klientov. Pred odoslaním si ju môžete pozrieť tlačidlom **Zobraziť, čo sa odošle**. Po odoslaní appka ukáže číslo hlásenia. Ak odoslanie zlyhá, ponúkne uloženie diagnostiky do súboru a webový formulár,
- cez formulár bez účtu na [lawoss.app/sk/alfa/hlasenie](https://lawoss.app/sk/alfa/hlasenie) (CZ: [lawoss.app/cz/alfa/hlasenie](https://lawoss.app/cz/alfa/hlasenie)), kde môžete priložiť aj snímku obrazovky,
- v [issues forku](https://github.com/Omni-Legal-Products/lawoss/issues),
- v Telegram skupine testerov LAWOSS.

Uveďte:

- kroky, ktoré chybu vyvolajú, a čo ste čakali oproti tomu, čo sa stalo,
- verziu appky (v Nastaveniach, v časti Aktualizácie, riadok Aktuálna verzia; na macOS aj v menu About LAWOSS),
- operačný systém s verziou a architektúrou (arm64 alebo x64),
- snímku obrazovky, ak v nej nie sú klientske údaje ani kľúče.

Do hlásenia nikdy nevkladajte API kľúče, heslá ani údaje skutočných klientov.

## 8. Známe problémy

Tieto problémy poznáme. Ak narazíte na iný prejav, nahláste ho podľa časti 7.

- **Nepodpísaný inštalátor pre Windows.** Windows SmartScreen pri prvom spustení varuje. Postup je v časti 2. Podpis príde v neskoršej verzii. Zostava pre macOS je podpísaná a notarizovaná.
- **Prihlásenie predplatným Claude (Pro/Max) appka od 8. 12. 2026 neponúka.** Podmienky Anthropic ho aplikáciám tretích strán nedovoľujú. Pripojte Anthropic API kľúčom z Claude Console; predplatné Max, Ultra a Team zahŕňa mesačné API kredity, ktoré sa čerpajú týmto kľúčom.
- **Gemini cez OpenRouter môže zlyhať.** Skúste iný model alebo poskytovateľa.
- **Prípady zaevidované staršou alfou sa nezlúčia.** Ak ste rovnaký priečinok zaevidovali v alfe `bd7737a99` alebo staršej, prípad môže mať kartu v `Spisy/spis-…` aj v priečinku s dokumentmi. Na skúšku novej verzie pripojte čerstvú kópiu klienta.
- **Šablóny kariet pre trestné, rodinné, občianske a správne veci** ešte nie sú. Karta takej veci ukáže len zúčastnené osoby. Sumy karta prípadu zatiaľ neukazuje.
- **Chránený režim ISIR na Windows x64** môže pri čakaní na pripravenosť virtuálneho stroja doraziť na časový limit ([issue 384](https://github.com/Omni-Legal-Products/lawoss/issues/384)).
- **OZ 2027: report závisí od modelu.** Pri GPT-6.2 Sol sa report LAWOSS v teste zobrazil v režime A aj B. Slabší model (napríklad GPT-5.6 Luna) pri krátkej otázke na konkrétnu zmluvu niekedy odpovie len textom. Vecný záver je aj tak uvedený; report si vyžiadate vetou „Zobraz výsledok ako report LAWOSS.“
- **Datové schránky a schránka slovensko.sk len v testovacom prostredí.** Alfa sa pripojí len k czebox.cz a UPVS FIX. Produkčné schránky prídu v neskoršej verzii.
- **Autor zmien vo Worde.** Ak asistent neuvedie autora, sledované zmeny majú meno „Eigenwelt Reviewer“. Iné meno uveďte v zadaní a pred odoslaním dokumentu ho skontrolujte. V ďalšej verzii tam bude LAWOSS.
- **Odkaz na stranu v chate.** Z odkazu v chate, napríklad „s. 4“, sa PDF otvorí na prvej strane. Na uvedenej strane sa otvorí z Obsahu spisu na stránke prípadu.
- **Dátumy v syntetických dátach** sú z októbra 2026, preto sa niektoré úlohy ukážu po lehote (časť 3).

## Pre technických testerov

Nasledujúce časti sú pre tých, ktorí si appku skladajú sami alebo ladia jej beh. Právnici ich zväčša nepotrebujú.

Postup akceptačného behu s kritériami PASS/FAIL je v [alfa akceptačnom protokole](lawoss-alpha-acceptance.md); aktuálny sprievodca prvým spustením má päť krokov (**Kancelária → Dokumenty → Toto sme našli → AI asistent → Pripravené**; voľba, ako agent pracuje, je v kroku AI asistent). Prejdené cesty na zabalenej appke sú v [D1](lawoss-d1-zabalena-appka-2026-10-05.md). D1 zo 4. až 5. 10. 2026 je historický snapshot iného buildu, nie dôkaz nového vydania.

### Overenie konkrétneho desktop balíčka

Inštalátory z osobnej pozvánky zo zdrojového commitu `70bf76b40` si môžete overiť podľa tabuľky. Na macOS použite `shasum -a 256` s cestou k DMG, na Windowse príkaz PowerShellu `Get-FileHash` s cestou k EXE a prepínačom `-Algorithm SHA256`.

| Inštalátor | Veľkosť v bajtoch | SHA-256 |
| --- | ---: | --- |
| `lawoss-mac-arm64-0.2.1-alpha.57.g70bf76b.dmg` | 719341201 | `f7b968ef6742e2e9e5e176a16bfe5de50c77251ccc3174d55ab8059905b766ab` |
| `lawoss-win-x64-0.2.1-alpha.58.g70bf76b.exe` | 671939641 | `df26762964e4886a9cd3acd7f4de64466d39f0970920ccedf1cf0b79d4590003` |
| `lawoss-win-arm64-0.2.1-alpha.58.g70bf76b.exe` | 640163724 | `6642c6f9ce1bc9a359e324c23db379f9e0d5938389d49ce62f1483a32e11a81d` |

V Nastaveniach → Debug prečítajte verziu, celý commit, kanál, target a stav identity.
`unavailable` znamená nedoložený pôvod staršieho balíčka. SHA z iného checkoutu ho nenahrádza.

Postup dokladovania podpisu, oboch profilov a publikácie je v [release evidence](release-evidence.md).
Draft nie je verejná distribúcia. Verejný ukazovateľ sa neposunie bez prijatej platformovej akceptácie.

### Syntetické dáta: kontrolný súčet a posun dátumov

Terminálové príkazy sú len pre technických testerov. Dataset sa sťahuje podľa [SYNTHETIC_DATA.md](../SYNTHETIC_DATA.md). Všetky príkazy nižšie spúšťajte **z koreňa repozitára** (priečinok, v ktorom je `package.json`). Príklady používajú stiahnutý súbor v `Downloads` a rozbalenie do priečinka `LAWOSS-data` v domovskom priečinku.

**1. Kontrolný súčet SHA-256.** Výsledok musí byť rovnaký ako SHA-256 v SYNTHETIC_DATA.md. Ak nie je, balík nepoužívajte.

macOS:

```bash
shasum -a 256 "$HOME/Downloads/2026-10-17-lawoss-slovak-okf-synthetic-dataset-v1.zip"
```

Windows (PowerShell):

```powershell
certutil -hashfile "$env:USERPROFILE\Downloads\2026-10-17-lawoss-slovak-okf-synthetic-dataset-v1.zip" SHA256
```

**2. Rozbalenie** do nového priečinka (dvojklikom alebo príkazom). Až po úspešnom kontrolnom súčte.

macOS:

```bash
mkdir -p "$HOME/LAWOSS-data" && python3 -m zipfile -e "$HOME/Downloads/2026-10-17-lawoss-slovak-okf-synthetic-dataset-v1.zip" "$HOME/LAWOSS-data"
```

Windows (PowerShell):

```powershell
py -m zipfile -e "$env:USERPROFILE\Downloads\2026-10-17-lawoss-slovak-okf-synthetic-dataset-v1.zip" "$env:USERPROFILE\LAWOSS-data"
```

**3. Verzia Pythonu.** Skript `shift_dates.py` potrebuje Python 3.11 alebo novší. Skontrolujte ju:

```bash
python3 --version
```

Na Windows:

```powershell
py --version
```

Ak je verzia nižšia než 3.11, skript skončí s kódom 2 a vypíše to. Novší Python je na python.org.

**4. Posun dátumov k dnešku** na kópii jednej kancelárie (pôvodný rozbalený balík ostane nedotknutý, cieľový priečinok nesmie existovať). Zadávajte vždy jeden priečinok kancelárie, nikdy koreň balíka.

macOS:

```bash
python3 lawoss/testing/synthetic-sk/shift_dates.py --source "$HOME/LAWOSS-data/LAWOSS-SK-synthetic-v1/02_OKF_kancelaria" --dest "$HOME/LAWOSS-data/dnes/02_OKF_kancelaria"
```

Windows (PowerShell):

```powershell
py lawoss\testing\synthetic-sk\shift_dates.py --source "$env:USERPROFILE\LAWOSS-data\LAWOSS-SK-synthetic-v1\02_OKF_kancelaria" --dest "$env:USERPROFILE\LAWOSS-data\dnes\02_OKF_kancelaria"
```

Potom v appke pripájajte klientov z kópie `dnes\02_OKF_kancelaria\Klienti`. Voľby `--as-of` a `--today` a presný rozsah posunu sú v [README skriptu](../lawoss/testing/synthetic-sk/README.md).

### Build zo zdrojov

Predpripravené inštalátory z pozvánky obsahujú aplikáciu, engine aj runtime. Ak si chcete zostaviť vlastný inštalátor, zdrojom aktuálnej alfy z pozvánky je [commit 70bf76b40](https://github.com/Omni-Legal-Products/lawoss/tree/70bf76b401765fab7ca2761d51386669254f6680).

**Vlastná zostava cez GitHub Actions.** Vo svojom forku povoľte Actions a vytvorte vetvu z uvedeného commitu. V karte Actions vyberte [workflow macOS](../.github/workflows/alpha-macos-aarch64.yml) alebo [workflow Windows x64 a ARM64](../.github/workflows/alpha-windows-x64.yml) a v **Run workflow** vyberte túto vetvu. Pre macOS nastavte vo forku repository variable `MACOS_NOTARIZE=false`. Pre vlastný nepodpísaný build zvoľte `allow_unsigned_internal=true`, `draft=true` a základnú verziu `0.2.1`. Vo Windows workflowe ponechajte `publish=true`, aby vytvoril koncept vydania. Workflow pripraví engine zo zdrojov, zostaví sandbox runtime a zabalí aplikáciu. Po úspešnom behu nájdete svoje DMG alebo EXE v koncepte vydania vo vlastnom forku. Číslo alfy sa odvíja od poradového čísla vášho behu.

**Lokálne zostavenie na vlastnom počítači.** Použite Git, presne Node 24.22.1 podľa `.nvmrc`, pnpm 11.4.0 a Bun 1.4.4. Balík nástrojov kontroluje aj patch verziu Node. Ak používate wrapper pnpm, nastavte `LAWOSS_BUILD_PNPM_CLI` na absolútnu cestu k skutočnému súboru `pnpm/bin/pnpm.mjs` verzie 11.4.0. Na Macu sú pre natívne moduly potrebné Xcode Command Line Tools a CMake dostupný v PATH (`cmake --version`). Na Windowse potrebujete Visual Studio Build Tools s podporou C++. Na Windowse povoľte dlhé cesty pri klonovaní (`git clone -c core.longpaths=true …`).

```sh
git clone https://github.com/Omni-Legal-Products/lawoss.git
cd lawoss
git switch --detach 70bf76b401765fab7ca2761d51386669254f6680
pnpm install --frozen-lockfile
```

Pred buildom pripravte sandbox runtime pre cieľovú platformu podľa [sandbox workflowu](../.github/workflows/sandbox-runtime.yml). Rovnaký archív môžete počas jeho retencie stiahnuť cez `gh run download` po prihlásení do GitHubu. Napríklad pre Mac:

```sh
gh run download 46630207030 -R Omni-Legal-Products/lawoss -n sandbox-runtime-darwin-arm64 -D .work/alpha-runtime
mkdir -p apps/server/resources/agent-sandbox/runtime
tar -xzf .work/alpha-runtime/sandbox-runtime.tgz -C apps/server/resources/agent-sandbox/runtime
node scripts/sandbox/verify-runtime.mjs
export NODE_OPTIONS=--max-old-space-size=6144
pnpm --filter @legalwork/desktop build:electron
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --dir apps/desktop exec electron-builder --config electron-builder.yml -c.mac.identity=- --mac --arm64 --publish never
```

Na Windowse spustite príkazy v Git Bash, zvoľte beh `46755775756` a archív `sandbox-runtime-win32-x64` alebo `sandbox-runtime-win32-arm64` podľa vášho počítača. Po rozbalení, overení runtime a `build:electron` použite `pnpm --dir apps/desktop exec electron-builder --config electron-builder.yml --win --x64 --publish never` alebo zmeňte posledný prepínač architektúry na `--arm64`. Výstup je v `apps/desktop/dist-electron`. Prvá príprava enginu potrebuje sieť a používa [recept z repozitára](../packages/opencode-release/build/README.md).

### Hlásenie chýb pri vlastnom builde

Okrem údajov z časti 7 uveďte:

- pri vlastnom builde s verziou `0.0.0` výstup `git rev-parse HEAD` a `git branch --show-current`,
- verziu Node,
- celý výpis chyby, ak padol `pnpm install` alebo `package:electron`.

### Konektory samostatného `opencode` CLI

Ak používate aj samostatný `opencode` CLI, appka pri každom spustení presunie MCP
konektory z `~/.config/opencode/opencode.json` (aj z `opencode.json` v pracovných
priečinkoch) do vlastnej databázy v `~/.config/legalwork/` a z pôvodného súboru
ich zmaže. Pred prvým presunom uloží kópiu dotknutého súboru ako
`<súbor>.bak-<dátum>`. Súbor si napriek tomu pred prvým spustením zálohujte sami
a konektory odvtedy pridávajte v appke. Návrat na starší build opisuje
[rollback-v0.1.21.md](rollback-v0.1.21.md).

### Výber modelu a jazyk

Doplnok k časti „Ako pripojiť model“ v D1.

- Pri **jednom** pripojenom poskytovateľovi appka vyberie jeho predvolený model,
  ak vie volať nástroje, inak prvý chatový model s nástrojmi. Obrázkové, hlasové,
  prepisovacie a embedding modely preskočí. Pri **viacerých** poskytovateľoch
  model nevyberie; zvoľte ho dole v okne chatu.
- Chyba `No endpoints found that support tool use` znamená, že vybraný model
  alebo jeho endpoint nevie volať nástroje. Vyberte iný model.
- Anthropic: pripája sa len API kľúčom z Claude Console. Prihlásenie cez Claude
  Pro/Max appka neponúka (podmienky Anthropic). Kľúč nevkladajte do rozhovoru,
  snímok obrazovky ani hlásení.
- Jazyk prepnete v hlavičke rozhovoru alebo v Nastaveniach; obe miesta zdieľajú
  jednu voľbu. Na výber je slovenčina, čeština, angličtina a nemčina, predvolený
  je jazyk systému.

### Ladiaci port Electronu

Od upstream syncu v0.2.1 je aplikačný CDP port predvolene vypnutý.
Zabalená aplikácia ho nepovolí ani pri nastavenej premennej. Nezabalený
vývojový beh ho otvorí iba na výslovne zadanom porte. Kto sa na CDP pripojí,
riadi okno aplikácie aj jej session.

Hodnota `LEGALWORK_ELECTRON_REMOTE_DEBUG_PORT=off` ostáva kompatibilná,
ale pre predvolené vypnutie už nie je potrebná.

Konkrétny port pre ladenie nastavíte takto:

```bash
LEGALWORK_ELECTRON_REMOTE_DEBUG_PORT=9823 pnpm dev
```

Skript `scripts/legalwork-debug.sh` si port nastavuje sám.
