# Nastavenia

Nastavenia otvoríte tlačidlom **Nastavenia** (ozubené koliesko) v bočnom paneli. V hlavičke nastavení je výber klienta, ktorého nastavenia upravujete, a prepínač **Pokročilé** (pozri [Prvé spustenie](zaciatok.md)).

## Prehľad

Navrchu je pole **Čo chcete nastaviť?**. Hľadá v názvoch kariet aj v konkrétnych voľbách a nezáleží na diakritike, napríklad `priecinky` alebo `yolo`. Karta so štítkom **Pokročilé** pri otvorení zapne pokročilý režim.

Pod ním vidíte, či je pripojený **AI model**, koľko **registrov** je pripojených, či je vyplnené meno **advokáta** a ako agent koná (podľa pravidiel alebo YOLO Mode). Oranžová bodka znamená, že treba niečo doplniť; dlaždica vás tam zavedie.

Karty sú v skupinách **AI a nástroje**, **Kancelária**, **Dôvernosť a prístup** a **Aplikácia**, rovnako v prehľade aj v bočnom paneli.

## Karty, ktoré sú vždy

| Karta | Na čo slúži |
| --- | --- |
| [Nastavenia](legalwork://app/settings/general) | Prehľad: hľadanie, čo je pripravené a čo ešte chýba, karty podľa skupín. |
| [Poskytovatelia AI](legalwork://app/settings/ai) | Poskytovatelia a modely, AI hranice, OCR skenov. Pozri [AI a modely](ai-a-modely.md). |
| [Integrácie](legalwork://app/settings/extensions) | LAWOSS Marketplace, konektory, skilly, pluginy, úložisko súborov. Pozri [Integrácie](integracie.md). |
| [Skills](legalwork://app/settings/workflows/skills) | Knižnica skillov, úpravy a import miestnych balíkov. |
| [Prístup k priečinkom](legalwork://app/settings/permissions) | Autorizované priečinky a prístup k súborom pre vybraného klienta. |
| [Kancelária a štýl](legalwork://app/settings/personalisation) | Meno advokáta, profil kancelárie, pokyny pre asistenta, lokálna pamäť a tón odpovedí. |
| **Jazyk** | Jazyk rozhrania: slovenčina, čeština, angličtina, nemčina alebo **Podľa systému**. |
| [Aktualizácie](legalwork://app/settings/updates) | Verzia aplikácie a aktualizácie. |

## Karty v pokročilom režime

| Karta | Na čo slúži |
| --- | --- |
| [Oprávnenia nástrojov](legalwork://app/settings/safety) | Čo smie agent robiť sám, bez pýtania, naprieč všetkými klientmi; navrchu je **YOLO Mode** (pozri [Chaty](chaty.md)). |
| [Upozornenia](legalwork://app/settings/notifications) | Upozornenia na úlohy. |
| [Zobrazenie](legalwork://app/settings/shell) | Návrhy úloh, náklady a uvažovanie modelu v chate. |
| [Tajné údaje](legalwork://app/settings/environment) | Kľúče API a heslá k službám, ku ktorým sa agent pripája. Kľúč zadajte sem, nie do chatu. |
| [Súkromie](legalwork://app/settings/preferences) | Skrytie appky pri zdieľaní alebo nahrávaní obrazovky. Analytika používania je v LAWOSS natrvalo vypnutá a nedá sa zapnúť. |
| [Doplnky Office](legalwork://app/settings/office-addins) | Pozri [Pokročilý režim](pokrocily-rezim.md). |
| [Tabuľková kontrola](legalwork://app/settings/tabular-review) | Predvolené nastavenia nových tabuľkových kontrol. Pozri [Pokročilý režim](pokrocily-rezim.md). |

## Prístup k priečinkom

Agent pracuje v priečinku klienta a v jeho [pripojených priečinkoch](klienti-a-pripady.md). Priečinky iného klienta, priečinok s viacerými klientmi ani priečinok nad priečinkom klienta neautorizujte; agent by potom videl aj súbory iných klientov. Ak priečinky mimo klienta spravuje vaša organizácia, zmenu tu neuložíte.

## Aktualizácie

Na karte **Aktualizácie** zvoľte **Skontrolovať teraz**. Pripravenú verziu nainštalujete tlačidlom **Nainštalovať a reštartovať**; aktívne úlohy sa tým prerušia. **Kontrolovať automaticky** hľadá nové verzie na pozadí. V časti **Kanál vydaní** je **Stabilný** (plne otestované vydania) a **Alfa** (najnovšie zmeny, môžu byť menej vyladené), ak ho vaša zostava ponúka.

V alfe pre pozvaných testerov sa appka zatiaľ neaktualizuje sama. O novej alfe vám pošleme e-mail a stiahnete ju z osobného odkazu v pozvánke. Aktualizácie priamo v appke pripravujeme, zapneme ich po notarizácii a podpise inštalátorov.

Súvisí: [AI a modely](ai-a-modely.md), [Integrácie](integracie.md), [Riešenie problémov](riesenie-problemov.md).
