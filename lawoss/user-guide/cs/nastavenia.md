# Nastavení

Nastavení otevřete tlačítkem **Nastavení** (ozubené kolečko) v postranním panelu. V záhlaví nastavení je výběr klienta, jehož nastavení upravujete, a přepínač **Pokročilé** (viz [První spuštění](zaciatok.md)).

## Přehled

Nahoře je pole **Co chcete nastavit?**. Hledá v názvech karet i v konkrétních volbách a nezáleží na diakritice, například `slozky` nebo `yolo`. Karta se štítkem **Pokročilé** při otevření zapne pokročilý režim.

Pod ním vidíte, zda je připojený **AI model**, kolik **rejstříků** je připojených, zda je vyplněné jméno **advokáta** a jak agent jedná (podle pravidel nebo YOLO Mode). Oranžová tečka znamená, že je třeba něco doplnit; dlaždice vás tam zavede.

Karty jsou ve skupinách **AI a nástroje**, **Kancelář**, **Důvěrnost a přístup** a **Aplikace**, stejně v přehledu i v postranním panelu.

## Karty, které jsou vždy

| Karta | K čemu slouží |
| --- | --- |
| [Nastavení](legalwork://app/settings/general) | Přehled: hledání, co je připravené a co ještě chybí, karty podle skupin. |
| [Poskytovatelé AI](legalwork://app/settings/ai) | Poskytovatelé a modely, hranice AI, OCR skenů. Viz [AI a modely](ai-a-modely.md). |
| [Integrace](legalwork://app/settings/extensions) | LAWOSS Marketplace, konektory, skilly, pluginy, úložiště souborů. Viz [Integrace](integracie.md). |
| [Skills](legalwork://app/settings/workflows/skills) | Knihovna skillů, úpravy a import místních balíčků. |
| [Přístup ke složkám](legalwork://app/settings/permissions) | Autorizované složky a přístup k souborům pro vybraného klienta. |
| [Kancelář a styl](legalwork://app/settings/personalisation) | Jméno advokáta, profil kanceláře, pokyny pro asistenta, místní paměť a tón odpovědí. |
| **Jazyk** | Jazyk rozhraní: slovenština, čeština, angličtina, němčina nebo **Podle systému**. |
| [Aktualizace](legalwork://app/settings/updates) | Verze aplikace a aktualizace. |

## Karty v pokročilém režimu

| Karta | K čemu slouží |
| --- | --- |
| [Oprávnění nástrojů](legalwork://app/settings/safety) | Co smí agent dělat sám, bez ptaní, napříč všemi klienty; nahoře je **YOLO Mode** (viz [Chaty](chaty.md)). |
| [Oznámení](legalwork://app/settings/notifications) | Oznámení o úlohách. |
| [Zobrazení](legalwork://app/settings/shell) | Návrhy úkolů, náklady a uvažování modelu v chatu. |
| [Tajné údaje](legalwork://app/settings/environment) | Klíče API a hesla ke službám, ke kterým se agent připojuje. Klíč zadejte sem, ne do chatu. |
| [Soukromí](legalwork://app/settings/preferences) | Skrytí aplikace při sdílení nebo nahrávání obrazovky. Analytika používání je v LAWOSS natrvalo vypnutá a nelze ji zapnout. |
| [Doplňky Office](legalwork://app/settings/office-addins) | Viz [Pokročilý režim](pokrocily-rezim.md). |
| [Tabelární přehled](legalwork://app/settings/tabular-review) | Výchozí nastavení nových tabulkových kontrol. Viz [Pokročilý režim](pokrocily-rezim.md). |

## Přístup ke složkám

Agent pracuje ve složce klienta a v jeho [připojených složkách](klienti-a-pripady.md). Složky jiného klienta, složku s více klienty ani složku nad složkou klienta neautorizujte; agent by pak viděl i soubory jiných klientů. Pokud složky mimo klienta spravuje vaše organizace, změnu zde neuložíte.

## Aktualizace

Na kartě **Aktualizace** zvolte **Zkontrolovat nyní**. Připravenou verzi nainstalujete tlačítkem **Nainstalovat a restartovat**; aktivní úlohy se tím přeruší. **Kontrolovat automaticky** hledá nové verze na pozadí. V části **Kanál vydání** je **Stabilní** (plně otestovaná vydání) a **Alfa** (nejnovější změny, mohou být méně vyladěné), pokud ho vaše sestava nabízí.

V alfě pro pozvané testery se aplikace zatím neaktualizuje sama. O nové alfě vám pošleme e-mail a stáhnete ji z osobního odkazu v pozvánce. Aktualizace přímo v aplikaci připravujeme, zapneme je po notarizaci a podpisu instalátorů.

Související: [AI a modely](ai-a-modely.md), [Integrace](integracie.md), [Řešení problémů](riesenie-problemov.md).
