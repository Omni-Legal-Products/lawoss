# Klienti a případy

Otevřít v LAWOSS: [Klienti](legalwork://app/projects), [Přístup ke složkám](legalwork://app/settings/permissions).

## Postranní panel

Nahoře v postranním panelu jsou **Dnes**, **Nový chat** a **Přidat klienta**. Pod nimi je sekce **Klienti**; v jejím záhlaví tlačítko **Klienti a případy** otevře přehled všech klientů a **Přidat klienta** začne přidání dalšího. Sekce **Připnuté chaty** a **Nedávné chaty** jsou v pokročilém režimu; bez něj jsou ve výchozím stavu vypnuté a zapnete je v přizpůsobení postranního panelu.

Pod rozbaleným klientem jsou položky **Přehled**, **Případy**, **Chaty**, **Soubory** a **Připojené složky**. Ostatní zapnuté položky jsou pod **Více**. V [pokročilém režimu](pokrocily-rezim.md) jsou všechny v jednom seznamu, včetně **Lhůty**, **Tabelární přehled**, **Úkoly** a **Pracovní prostor**.

Pod **Případy** je každý případ klienta, pod případem jeho chaty a **Nový chat**. Pokud klient zatím nemá případ, zobrazí se **Zatím bez případů.**

## Přidat klienta nebo případ

- **Přidat klienta** otevře stejný postup jako při prvním spuštění: vyberete složku a LAWOSS ukáže **Toto jsme našli**. Viz [První spuštění](zaciatok.md).
- Na stránce **Klienti a případy** je také **Připojit existující složku klienta** a **Nový případ**.
- Klient nemůže být uvnitř jiného klienta. Pokud složka nese kód jiného klienta, LAWOSS ji jako klienta ani případ nepřipojí a nabídne klienta, kterému složka patří.

## Přehled klienta

Po výběru složky LAWOSS automaticky otevře **Přehled** a místně projde také podsložky. Nad výsledky uvidíte přesnou cestu. Při výběru jednoho spisu zůstane rozsahem zvolený spis. V části **Podklady a pokrytí** můžete vyhledávat v textu, otevřít originál a rozlišit přečtené, částečně přečtené a nečitelné dokumenty. Funguje také složka s PDF a Wordem bez souborů Markdown.

Jednoznačně pojmenované případy získají vlastní kartu v **Případech**. Pojmenované podsložky klienta s podklady, například „Spor o vrácení zálohy 2025“, LAWOSS nabídne jako návrh případu. Platí to i pro věci ve sběrné složce jako **Spisy**. Pracovní složky jako **Korespondence**, **Podklady** nebo číslované složky OKF se nenavrhují. U návrhů ze složek a souvisejících dokumentů zvolte **Zaevidovat případy**. V režimu uložení pomocných souborů mimo klienta se zápis karet do spisu spustí až tímto tlačítkem. **Obnovit z disku** zpracuje změny. **Uložit přehled** uloží samostatný Markdown. Pro podrobnější analýzu nabízí Přehled volbu **Rozpoznat další případy pomocí AI** s výběrem zdrojů a zobrazením modelu. Návrh posoudíte ve stejném okně.

Dokud klient nemá zpracované případy, jsou nahoře v přehledu tři kroky: **Složka**, **Případy** a **Zpracování**, vždy s jednou další akcí. Během čtení vidíte, kolik dokumentů už LAWOSS prošel a ve které složce právě je.

**Složka klienta** pod přehledem je mapa dokumentů: z jakých složek se skládá, jaké druhy dokumentů v nich jsou, jak přibývaly po měsících a co přibylo naposledy. Kliknutí na složku zúží celou mapu jen na ni, kliknutí na dokument ho otevře. Druh dokumentu se určuje podle názvu a přípony souboru, ne z obsahu; co název neřekne, jsou **Ostatní**. Datum je z názvu souboru, jinak z poslední změny na disku. Podrobnosti jsou v části **Podklady a pokrytí**.

**Přehled** pod klientem ukazuje **Přehled klienta**: jeho **Případy** s fází a dalším krokem, **Nejbližší lhůty**, **Nejbližší termín**, **Otevřené úkoly**, **Vstupy klienta** a **Chaty klienta**. Odkaz **Všechny lhůty klienta** otevře registr lhůt jen pro tohoto klienta. Údaje se čtou z pomocných souborů OKF ve složce klienta; pokud se něco nedalo přečíst, přehled to napíše (například **Podklady se nepodařilo přečíst, lhůty proto nejsou známé.**).

V bloku **Údaje o klientovi** přehled čte kartu klienta: typ osoby, zemi, IČO nebo jiný identifikátor, adresu, kdo za klienta jedná, kontakt a stav ověření v rejstříku. **Upravit** a **Uložit do karty klienta** zapíše jen změněná pole. Změna identifikačního údaje zruší příznak ověření. **Ověřit v rejstříku** připraví v chatu klienta ověření podle země (pro Česko ARES, pro Slovensko ORSR a RPO). Kartu asistent změní až po vašem schválení. **Otevřené úkoly** jsou v jednom seznamu napříč případy, i bez termínu.

Karta případu se řídí druhem věci a nepředpokládá spor ani částku. U řízení ukáže jednání a podání, u korporátní agendy subjekty a změnu, jinak zúčastněné osoby. Případ bez zpracovaných podkladů má štítek **Zatím nezpracováno** a na své stránce tlačítko **Zpracovat případ**.

## Případ

Kliknutím na případ otevřete jeho stránku. Karta **Přehled** shrnuje případ v blocích (například **Základ**, **Řízení**, **Korporátní agenda**, **Duševní vlastnictví**) podle toho, co LAWOSS rozpozná ze souborů. Bloky změníte přes **Upravit** a **Uložit do karty případu**. Karta **Co víme** ukazuje záznamy z paměti případu.

**Obsah spisu** seřadí dokumenty případu podle data listiny, od nejstaršího; pořadí obrátíte kliknutím na **Od nejstarších**. Datum je ze záznamu v paměti případu, z e-mailu, z textu dokumentu nebo z názvu souboru a u každého dokumentu vidíte, odkud je. Datum poslední změny souboru se nepoužívá. Znak ✓ má jen datum, které ověřil člověk. Pokud zdroje uvádějí různá data, dokument má štítek **Ověřit datum**. Dokumenty **Bez data listiny** jsou vždy na konci. Pokud záznam případu uvádí stranu PDF, tlačítko **s. 4** otevře dokument přímo na ní.

Tužka vedle názvu otevře **Přejmenovat případ**. Zadejte nový název a zvolte **Uložit**. Změna se týká názvu na kartě případu. Soubory a složku najdete na původní cestě. Pokud se karta mezitím změnila, obnovte přehled a zkuste úpravu znovu.

Na stránce případu jsou také **Rozpracované chaty** s tlačítkem **Pokračovat**, **Časová osa**, **Lhůty v příštích 14 dnech** a **Otevřené úkoly**.

Rychlé akce otevřou chat k případu s připraveným úkolem: **Shrň případ**, **Zkontroluj lhůty**, **Připrav odpověď**, **Přidat dokument** a **Ověř klienta**. Pod **Další práce na případu** jsou **Příprava na jednání**, **Rešerše**, **Strategie**, **Revize dokumentu**, **Dopis klientovi** a **Vyhotovit dokument (Word/PDF)**. Rychlé akce potřebují připojený model; pokud chybí, stránka nabídne **Otevřít nastavení AI**.

Dokumenty můžete na stránku případu přetáhnout. Uloží se do případu a čekají na zařazení (viz [Dnes a lhůty](dnes-a-lehoty.md)).

## Připojené složky

Pokud má klient dokumenty i mimo svou hlavní složku, připojte je v **Připojené složky** tlačítkem **Připojit složku**. V chatech tohoto klienta (i v jeho případech) je agent čte bez ptaní; pokud to dovolí oprávnění v nastavení, může v nich i upravovat soubory. V chatech jiných klientů se nejdřív zeptá. Soubory v nich LAWOSS netřídí. Složku odpojíte tlačítkem **Odpojit**; změna platí hned, i pro otevřené chaty.

Připojujte jen složku, která opravdu patří tomuto klientovi. Pokud složka nese kód jiného klienta nebo obsahuje složky více klientů, LAWOSS upozorní a nabídne **Nepřipojovat** nebo **Přesto připojit**. Nikdy nepřipojujte složku nad složkou klienta ani složku s jinými klienty.

## Soubory

**Soubory** pod klientem ukazují soubory ve složce klienta. Dokumenty z odpovědí agenta otevřete z odkazu v chatu.

### Elektronické podpisy v PDF

Při čtení vedle chatu můžete dokument rozšířit ikonou v pravém horním rohu. V desktopové čtečce zapněte **Nástroje PDF** pro výběr stránky, zvětšení nebo tisk. Nabídka se třemi tečkami vedle ikony rozšíření obsahuje akce souboru. Na Macu má tlačítko **Podepsat v Chevron7** u názvu souboru ikonu pera.

Otevřete PDF v **Souborech**. Nad stránkou rozbalte **Elektronické podpisy** s uvedeným počtem. U každého nalezeného podpisu nebo časového razítka si můžete zobrazit dostupné údaje, například formát, uvedenou podepisující osobu, vydavatele jejího certifikátu a uvedený čas. U nepodepsaného pole se v detailu zobrazí **Prázdná podpisová pole** s počtem. U nalezeného podpisu se zobrazí **Důvěryhodnost neověřena**. Pokud potřebujete potvrdit platnost či kvalifikovanost podpisu, důvěryhodnost certifikátu nebo platnost časového razítka, ověřte soubor v nástroji pro validaci podpisů.

Na Macu s Apple Silicon vyberte v náhledu nebo v nabídce místního PDF **Podepsat v Chevron7**. V potvrzovacím okně LAWOSS zkontrolujte soubor. V panelu Chevron7 zkontrolujte formát a certifikát a zadejte PIN. Podepsaná kopie s příponou `_podpisane` vznikne vedle originálu ve stejné složce a LAWOSS ji ohlásí jménem. Pokud výsledek není jistý, LAWOSS vás vyzve zkontrolovat Chevron7 a složku; podpis v takovém případě slepě neopakujte. Potřebujete Chevron7 1.36 nebo novější.

Na Windows vyberte v náhledu nebo v nabídce místního PDF **Podepsat v Autogramu**. Potřebujete nainstalovaný [Autogram](https://github.com/slovensko-digital/autogram/releases/latest) a ovladač ke kartě (např. eObčanka). Po potvrzení v LAWOSS Autogram zobrazí dokument, vyberete certifikát a zadáte PIN. Podepsaná kopie (PAdES) se uloží vedle originálu jako `název_signed.pdf`, originál zůstane beze změny. Pokud Autogram neběží, LAWOSS ho spustí.

Související: [Chaty](chaty.md), [Dnes a lhůty](dnes-a-lehoty.md), [Nastavení](nastavenia.md).
