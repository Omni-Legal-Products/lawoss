# Klienti a prípady

Otvoriť v LAWOSS: [Klienti](legalwork://app/projects), [Prístup k priečinkom](legalwork://app/settings/permissions).

## Bočný panel

Hore v bočnom paneli sú **Dnes**, **Nový chat** a **Pridať klienta**. Pod nimi je sekcia **Klienti**; v jej hlavičke tlačidlo **Klienti a prípady** otvorí prehľad všetkých klientov a **Pridať klienta** začne pridanie ďalšieho. Sekcie **Pripnuté chaty** a **Nedávne chaty** sú v pokročilom režime; bez neho sú predvolene vypnuté a zapnete ich v prispôsobení bočného panela.

Pod rozbaleným klientom sú položky **Prehľad**, **Prípady**, **Chaty**, **Súbory** a **Pripojené priečinky**. Ostatné zapnuté položky sú pod **Viac**. V [pokročilom režime](pokrocily-rezim.md) sú všetky v jednom zozname, vrátane **Lehoty**, **Tabuľková kontrola**, **Úlohy** a **Pracovný priestor**.

Pod **Prípady** je každý prípad klienta, pod prípadom jeho chaty a **Nový chat**. Ak klient zatiaľ nemá prípad, zobrazí sa **Zatiaľ bez prípadov.**

## Pridať klienta alebo prípad

- **Pridať klienta** otvorí ten istý postup ako pri prvom spustení: vyberiete priečinok a LAWOSS ukáže **Toto sme našli**. Pozri [Prvé spustenie](zaciatok.md).
- Na stránke **Klienti a prípady** je aj **Pripojiť existujúci priečinok klienta** a **Nový prípad**.
- Klient nemôže byť vnútri iného klienta. Ak priečinok nesie kód iného klienta, LAWOSS ho ako klienta ani prípad nepripojí a ponúkne klienta, ktorému priečinok patrí.

## Prehľad klienta

Po výbere priečinka LAWOSS automaticky otvorí **Prehľad** a lokálne prejde aj jeho podpriečinky. Nad výsledkami vidíte presnú cestu. Pri výbere jedného spisu zostáva rozsahom vybraný spis. V časti **Podklady a pokrytie** sa dá hľadať v texte, otvoriť originál a rozlíšiť úplne prečítané, čiastočné a nečitateľné podklady. Funguje aj priečinok s PDF a Wordom bez súborov Markdown.

Jednoznačne pomenované prípady z podkladov dostanú vlastnú kartu v **Prípadoch**. Pomenované podpriečinky klienta s podkladmi, napríklad „Spor o vrátenie zálohy 2025“, LAWOSS ponúkne ako návrh prípadu. Platí to aj pre veci v zbernom priečinku ako **Spisy**. Pracovné priečinky ako **Korešpondencia**, **Podklady** alebo číslované priečinky OKF sa nenavrhujú. Pri návrhoch z priečinkov a súvisiacich dokumentov kliknite na **Zaevidovať prípady**. V režime uloženia pomocných súborov mimo klienta sa zápis kariet do spisu spustí až týmto tlačidlom. **Obnoviť z disku** spracuje zmeny. **Uložiť prehľad** uloží samostatný Markdown. Pre podrobnejšiu analýzu je priamo v Prehľade voľba **Rozpoznať ďalšie prípady pomocou AI** s výberom konkrétnych zdrojov a zobrazením modelu. Rozpoznaný návrh sa posudzuje v tom istom okne.

Kým klient nemá spracované prípady, navrchu prehľadu sú tri kroky: **Priečinok**, **Prípady** a **Spracovanie**, vždy s jednou ďalšou akciou. Počas čítania vidíte, koľko dokumentov už LAWOSS prešiel a v ktorom priečinku práve je.

**Priečinok klienta** pod prehľadom je mapa dokumentov: z ktorých priečinkov sa skladá, aké druhy dokumentov v nich sú, ako pribúdali po mesiacoch a čo pribudlo naposledy. Kliknutie na priečinok zúži celú mapu len naň, kliknutie na dokument ho otvorí. Druh dokumentu sa určuje podľa názvu a prípony súboru, nie z obsahu; čo názov nepovie, je **Ostatné**. Dátum je z názvu súboru, inak z poslednej zmeny na disku. Podrobnosti sú v **Podklady a pokrytie**.

**Prehľad** pod klientom ukazuje **Prehľad klienta**: jeho **Prípady** s fázou a ďalším krokom, **Najbližšie lehoty**, **Najbližší termín**, **Otvorené úlohy**, **Vstupy klienta** a **Chaty klienta**. Odkaz **Všetky lehoty klienta** otvorí register lehôt len pre tohto klienta. Údaje sa čítajú z pomocných súborov OKF v priečinku klienta; ak sa niečo nedalo prečítať, prehľad to napíše (napríklad **Podklady sa nepodarilo prečítať, lehoty preto nie sú známe.**).

V bloku **Údaje o klientovi** prehľad číta kartu klienta: typ osoby, krajinu, IČO alebo iný identifikátor, adresu, kto za klienta koná, kontakt a stav overenia v registri. **Upraviť** a **Uložiť do karty klienta** zapíše len zmenené polia. Zmena identifikačného údaja zruší príznak overenia. **Overiť v registri** pripraví v chate klienta overenie podľa krajiny (pre Slovensko ORSR a RPO, pre Česko ARES). Kartu asistent zmení až po vašom schválení. **Otvorené úlohy** sú v jednom zozname naprieč prípadmi, aj bez termínu.

Karta prípadu sa riadi druhom veci a nepredpokladá spor ani sumu. Pri konaní ukáže pojednávania a podania, pri korporátnej agende subjekty a zmenu, inak zúčastnené osoby. Prípad bez spracovaných podkladov má štítok **Zatiaľ nespracované** a na svojej stránke tlačidlo **Spracovať prípad**.

## Prípad

Kliknutím na prípad otvoríte jeho stránku. Karta **Prehľad** zhŕňa prípad v blokoch (napríklad **Základ**, **Konanie**, **Korporátna agenda**, **Duševné vlastníctvo**) podľa toho, čo LAWOSS rozpozná zo súborov. Bloky zmeníte cez **Upraviť** a **Uložiť do karty prípadu**. Karta **Čo vieme** ukazuje záznamy z pamäte prípadu.

**Obsah spisu** zoradí dokumenty prípadu podľa dátumu listiny, od najstaršieho; poradie obrátite kliknutím na **Od najstarších**. Dátum je zo záznamu v pamäti prípadu, z e-mailu, z textu dokumentu alebo z názvu súboru a pri každom dokumente vidíte, odkiaľ je. Dátum poslednej zmeny súboru sa nepoužíva. Znak ✓ má len dátum, ktorý overil človek. Ak zdroje uvádzajú rôzne dátumy, dokument má štítok **Overiť dátum**. Dokumenty **Bez dátumu listiny** sú vždy na konci. Ak záznam prípadu uvádza stranu PDF, tlačidlo **s. 4** otvorí dokument priamo na nej.

Ceruzka vedľa názvu otvorí **Premenovať prípad**. Zadajte nový názov a zvoľte **Uložiť**. Zmena platí pre názov na karte prípadu. Súbory a priečinok nájdete na pôvodnej ceste. Ak sa karta medzičasom zmenila, obnovte prehľad a skúste úpravu znova.

Na stránke prípadu sú aj **Rozpracované chaty** s tlačidlom **Pokračovať**, **Časová os**, **Lehoty v najbližších 14 dňoch** a **Otvorené úlohy**.

Rýchle akcie otvoria chat k prípadu s pripravenou úlohou: **Zhrň prípad**, **Skontroluj lehoty**, **Priprav odpoveď**, **Pridať dokument** a **Over klienta**. Pod **Ďalšia práca na prípade** sú **Príprava na pojednávanie**, **Rešerš**, **Stratégia**, **Revízia dokumentu**, **List klientovi** a **Vyhotoviť dokument (Word/PDF)**. Rýchle akcie potrebujú pripojený model; ak chýba, stránka ponúkne **Otvoriť nastavenia AI**.

Dokumenty môžete na stránku prípadu pretiahnuť. Uložia sa do prípadu a čakajú na zaradenie (pozri [Dnes a lehoty](dnes-a-lehoty.md)).

## Pripojené priečinky

Ak má klient dokumenty aj mimo svojho hlavného priečinka, pripojte ich v **Pripojené priečinky** tlačidlom **Pripojiť priečinok**. V chatoch tohto klienta (aj v jeho prípadoch) ich agent číta bez pýtania; ak to dovolia oprávnenia v nastaveniach, môže v nich aj upravovať súbory. V chatoch iných klientov sa najprv opýta. Súbory v nich LAWOSS neusporadúva. Priečinok odpojíte tlačidlom **Odpojiť**; zmena platí hneď, aj pre otvorené chaty.

Pripájajte len priečinok, ktorý naozaj patrí tomuto klientovi. Ak priečinok nesie kód iného klienta alebo obsahuje priečinky viacerých klientov, LAWOSS upozorní a ponúkne **Nepripojiť** alebo **Pripojiť aj tak**. Nikdy nepripájajte priečinok nad priečinkom klienta ani priečinok s inými klientmi.

## Súbory

**Súbory** pod klientom ukazujú súbory v priečinku klienta. Dokumenty z odpovedí agenta otvoríte z odkazu v chate.

### Elektronické podpisy v PDF

Pri čítaní vedľa chatu môžete dokument rozšíriť ikonou v pravom hornom rohu. V desktopovej čítačke zapnite **Nástroje PDF** pre výber strany, zväčšenie alebo tlač. Ponuka s tromi bodkami vedľa ikony rozšírenia obsahuje akcie súboru. Na Macu má tlačidlo **Podpísať v Chevron7** pri názve súboru ikonu pera.

Otvorte PDF v **Súboroch**. Nad stranou rozbaľte **Elektronické podpisy** s uvedeným počtom. Pre každý nájdený podpis alebo časovú pečiatku si môžete pozrieť dostupné údaje, napríklad formát, uvedenú podpisujúcu osobu, vydavateľa jej certifikátu a uvedený čas. Pri nepodpísanom poli sa v detaile zobrazí **Prázdne podpisové polia** s počtom. Pri nájdenom podpise sa zobrazí **Dôveryhodnosť neoverená**. Ak chcete potvrdiť platnosť či kvalifikovanosť podpisu, dôveryhodnosť certifikátu alebo platnosť časovej pečiatky, overte súbor v nástroji na validáciu podpisov.

Na Macu s Apple Silicon vyberte v náhľade alebo v ponuke lokálneho PDF **Podpísať v Chevron7**. Skontrolujte súbor v potvrdzovacom okne LAWOSS. V paneli Chevron7 skontrolujte formát a certifikát a zadajte PIN. Podpísaná kópia s príponou `_podpisane` vznikne vedľa originálu v tom istom priečinku a LAWOSS ju ohlási menom. Ak výsledok nie je istý, LAWOSS vás vyzve skontrolovať Chevron7 a priečinok; podpis vtedy neopakujte naslepo. Potrebujete Chevron7 1.36 alebo novší.

Na Windows vyberte v náhľade alebo v ponuke lokálneho PDF **Podpísať v Autograme**. Potrebujete nainštalovaný [Autogram](https://github.com/slovensko-digital/autogram/releases/latest) a pre občiansky preukaz aj eID klient zo slovensko.sk. Po potvrdení v LAWOSS Autogram zobrazí dokument, vyberiete certifikát a zadáte PIN. Podpísaná kópia (PAdES) sa uloží vedľa originálu ako `názov_signed.pdf`, originál zostane nezmenený. Ak Autogram nebeží, LAWOSS ho spustí.

Súvisí: [Chaty](chaty.md), [Dnes a lehoty](dnes-a-lehoty.md), [Nastavenia](nastavenia.md).
