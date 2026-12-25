/**
 * SHA-256 of every SKILL.md body LAWOSS has ever bundled for the OKF skills
 * (novy-spis SK and CS, okf-pamat, usporiadaj-spis, roztried-spis SK and CS, vystup-dokumentu), including `dev` 39a27747
 * and #105. An installed body with one of these hashes is unmodified and may be
 * replaced by the current bundle; any other body is a user customization.
 *
 * The hash is taken over `installedSkillBody()` of the stored file: frontmatter
 * removed, CRLF as LF, trimmed, one trailing newline. Generated from
 * `git log --follow --full-history` of the four files plus HEAD; when a bundled
 * SKILL.md changes, add the new hash here (a test fails until it is listed).
 */
import { pamatSkillBody } from "./skill-bundle";

export const BUNDLED_OKF_SKILL_HASHES: ReadonlySet<string> = new Set([
  "c31318ec5f6d1d66fbc164782b75868ab2df46a8fb9164bd647f2dfedf5e0567", // lawoss/okf-pamat/SKILL.md @ dátum listiny a strana PDF (#page=N)
  "ffdbc7636f5f489777a72d480f595872b6e27c4822f441796b8c4e8d74fe55b6", // lawoss/skills/roztried-spis/SKILL.cs.md @ staré karty případů (MČ 16. 12. 2026)
  "8a8dca6dbb4b72d8628e83147e4b916fe4e23fd5a41e29d88d6b35f6e8333ec7", // lawoss/skills/roztried-spis/SKILL.md @ staré karty prípadov (MČ 16. 12. 2026)
  "01de6798b2d44beedba136b36b8741732db60f2974a82e5d2b75c0c01391508e", // lawoss/okf-pamat/SKILL.md @ 04d3d2dc
  "04f60d70f08f79216840bb867333255668170d2bab7d7126693fc7f6f2003d71", // lawoss/okf-pamat/SKILL.md @ 168221d2
  "0620619c4340d3dc6ed90f4115e005e00da68308048d26e224c676118c6ad663", // lawoss/skills/novy-spis/SKILL.md @ f253188a
  "067e3e8d9b438fa55b9b86cbdd2330a487a200ee3f4e4d821f91f66fb761ebd5", // lawoss/skills/novy-spis/SKILL.md @ #423 review, typ klienta a zavedenie priečinka chatu na mieste
  "0782b3b9aded745def112d42c2dc379015a07aac03e8a393bfa1b1b8b9aa79eb", // lawoss/okf-pamat/SKILL.md @ a4b540e2
  "0f68063b78c5df2d28b1fd525966889640d4aa9f8f5f5a8f969f6d243f62b7ba", // lawoss/okf-pamat/SKILL.md @ 61422e82
  "0f824e3f65eee0e2851a483713b951fb23fe73ff51b95ca68b4caec92917a2bf", // lawoss/okf-pamat/SKILL.md @ 0daa193a
  "1309443309d798500f740d9efbd6ea2a27bda441499baa0b3bfb6814280bdf73", // lawoss/skills/usporiadaj-spis/SKILL.md @ 0e0f8f76
  "17c279e7a27cb2b930e36f5cdcd9e9989d71c2bdfaaf5284b07df53778f6a034", // lawoss/okf-pamat/SKILL.md @ 4ea8c747
  "1aa12936d3e1c74377808cf4e32e2fdb843323ebbdcefe73199cd91e783f80fe", // lawoss/skills/novy-spis/SKILL.md @ bb5e869c
  "216dc56f9257ad5681d74935f6b2954ed6d56d6d5008ebc361985ac9e0fd9178", // lawoss/skills/novy-spis/SKILL.md @ caacdf9c
  "2571048a4af6d4375faf682a0f4b67c4c21bd78483d3d1e7e7ef76fe768edef0", // lawoss/okf-pamat/SKILL.md @ 0fa9dfbb
  "2ee9a6e11908e90e2df487bff8aff1edfb2be968aae61fb01e1bbff0f748f1b8", // lawoss/okf-pamat/SKILL.md @ PR B, jedna popiska Zapojené subjekty
  "31056d6d659154f8d5b18f5a4c4a80b674725eb28b62dbea730ef6d7b82a44a3", // lawoss/okf-pamat/SKILL.md @ 540df6cc
  "3413af4a2f7d29c4469c26d17ea387220eabd8e3e77db1e8e14ae0cc2294d1d3", // lawoss/skills/novy-spis/SKILL.md @ #423 review, validate pri vlastných .md advokáta
  "376b579194aa6b8f484050dd2fba08161a417c0c19831f2016852e33e16b70c0", // lawoss/okf-pamat/SKILL.md @ 55159fbb
  "38b1727bbee79e01ca9a5b8852adbe954937815248c132691ebc6f9c34323b18", // lawoss/skills/novy-spis/SKILL.md @ f8153756
  "485cd7d719e54b66d9f912ec31036a4f3376fc198ef6edf84e677dba7daca730", // lawoss/skills/novy-spis/SKILL.md @ #422, bez okf.config a so zamietnutou kartou
  "4996b5a816e15c26fe82a9f4028d5bf4e9cd88151c88d86f686a0d6d68fc6c09", // lawoss/okf-pamat/SKILL.md @ ef1fb80d
  "4a16ec42703a7f82276f1b908112162e0e5e77ebfdf9090f392b2735f3aa41ff", // lawoss/okf-pamat/SKILL.md @ de1b1075
  "4abb5a8ec848802c1fea97452d6619fc6a43ec6b21259672866a6d83498dadce", // lawoss/okf-pamat/SKILL.md @ 793ec793
  "504532d54e7aca0ea25bb2ba014bc0ed0d1f4d0bbf6d09a4d61a0387e93ef810", // lawoss/skills/roztried-spis/SKILL.md @ verdikt modelu o existujúcich priečinkoch (MČ 15. 12. 2026)
  "51e2d72de0cc390bbe2043b6579e33b036dae1ab8cf4fbd13a073d2dc921658a", // lawoss/skills/roztried-spis/SKILL.cs.md @ verdikt modelu o existujúcich priečinkoch (MČ 15. 12. 2026)
  "5626a0d6950460f6c7ac1269cd9dd533dd85d63582015a2286694a2b0816b79d", // lawoss/okf-pamat/SKILL.md @ 21a4bc44
  "5a4e2523f4cf7fce2827101e9dbbf2647ef00274a3302172e1f36c14df2568c6", // lawoss/skills/novy-spis/SKILL.cs.md @ 221da141
  "620c5a37406db608c75da2e348e2b42dd75cae6ff777c6f4aee429ba5c56c2a7", // lawoss/okf-pamat/SKILL.md @ 790a86c0
  "69106d7749a61f85289a7091dd0fa368b740b0da514fc3e156646909ec341218", // lawoss/skills/novy-spis/SKILL.cs.md @ #423, nový klient nástrojem lawoss_new_client
  "711fb73e3392ca523e31eae3ab31e19b7b4d2a3b3322ce75e8c02fdd405774bb", // lawoss/skills/novy-spis/SKILL.cs.md @ #422, bez okf.config a se zamítnutou kartou
  "7983d7a6c6a9f054495adc2a9ac339daed0ba5f02e126b7807f35f6a5c9459cf", // lawoss/skills/roztried-spis/SKILL (SK alebo CS) @ návrh modelom priamo v priečinku klienta (MČ 16. 12. 2026)
  "79b13383c649b2a9ba81bcb3ab2167d48b4744a0215090d735a2e007c2c8f0f4", // lawoss/okf-pamat/SKILL.md @ 1bc3f128
  "7a4323b22532d72555d01d39b6af4857406e007b3da42d72f473861b3502e223", // lawoss/skills/novy-spis/SKILL.md @ 221da141
  "7f0a61c1851ac80de6482b72b67a6abe086710e77e9901fdbe495f65056444c8", // lawoss/okf-pamat/SKILL.md @ b3d50764
  "8919acd9afbd404f716425a1502f8fd2e1604c3855e155bb921567f92d98808b", // lawoss/okf-pamat/SKILL.md @ ccc2db0a
  "8937c0e1a2fb5c0f405866ab7fbbfad1573ee84637a079ba4bc3364221841d2a", // lawoss/okf-pamat/SKILL.md @ f6bcae3c
  "8ca9ccca2915d9030465ecddb994d788cb0eac78d50f18c15d9715693cfe76ca", // lawoss/okf-pamat/SKILL.md @ 4aa50376
  "900d4d7ffeb1bd0aa8e3da4bf02b8bf757251d51a29dcd00554999678965f4bc", // lawoss/skills/roztried-spis/SKILL (SK alebo CS) @ návrh modelom priamo v priečinku klienta (MČ 16. 12. 2026)
  "93124c750445011a94aa1d871dbb8bca036dbb3c572931440da9e5caf28f0c80", // lawoss/okf-pamat/SKILL.md @ f0fc1a01
  "a2c70788ed40633426e6e2c610d8e8ffba149a5da4674daeb12ab48de6238d52", // lawoss/skills/novy-spis/SKILL.md @ #423, nový klient nástrojom lawoss_new_client
  "a6147662fc53862c5c362b6aa34fb188b59891c8aeea92bd2b4f7efcdcc1aef3", // lawoss/okf-pamat/SKILL.md @ e362496e
  "baae5bd4694a0c087d7874984b7d19fbda0776ea92ba8796d0a235016da51962", // lawoss/okf-pamat/SKILL.md @ 4614bc41
  "bb5fb85573e1eb75bf1b7485f6d27fd00c62ac48536f5e8dd2780c0a161db39f", // lawoss/okf-pamat/SKILL.md @ f8153756
  "c20a542047939ecc2f51646ba0c879a846e4d2faa0e04ead28cc82c53927765f", // lawoss/okf-pamat/SKILL.md @ 92e76c7e
  "c49d41dc57be0c1d03dd439feea6d5a09d2195a54d154466ab45611bff8e698e", // lawoss/skills/novy-spis/SKILL.md @ 84256f60
  "c9dc507b52c1329a4a47cdc2d01283be46a0264474b88c67495fddb80d854971", // lawoss/okf-pamat/SKILL.md @ e7fa23a0
  "d0348ac590c7bc19ac710d03ac9f60968bd74946884669d7587158e0ec63a5c1", // lawoss/okf-pamat/SKILL.md @ 055995f6
  "e59f795713a1609cdab1daa9e8b6377a38afe23a87d0700d06750c776df16c1c", // lawoss/okf-pamat/SKILL.md @ e0e3fd84
  "ea509e81c1860a6f4d34eae676e09a33d1b9ddb5e051e37aa21e950fc4c24928", // lawoss/skills/novy-spis/SKILL.md @ baa75858
  "f155b0cd265834f12efafaebe9dc5253a1b5db8484eec556c19761870a822a13", // lawoss/skills/novy-spis/SKILL.md @ 61422e82
  "f20e0208616f3fe50860caa94cbc004e776582d41948fbac278abfba224df922", // lawoss/skills/usporiadaj-spis/SKILL.md @ 0f9681d3
  "f7eee8ca3806176713d3d49afd5a08ca7850e756be9acd0f03c3575aaa57d82d", // lawoss/okf-pamat/SKILL.md @ b03f82fe
  "f872ac3d24a2b2bc2ce83a12c086fae5358ad8c64f66eb6c757adcf6d3c84191", // lawoss/skills/novy-spis/SKILL.cs.md @ caacdf9c
  "fcb9cad3b3d0bfc978d613671768811f8e49c8af5a2f6b9f9709e8c2d877469c", // lawoss/skills/novy-spis/SKILL.cs.md @ #423 review, typ klienta a zavedení složky chatu na místě
  "a8ca3ebdb54bde7da1f634dad40b2d659d392a4c7951bf4260473494d309bd59", // lawoss/skills/novy-spis/SKILL.cs.md @ #423 review, validate u vlastních .md advokáta
  "04f32050823952422a3675940a4eed0758acebbd37e07cb9eb72c710f6cd0638", // lawoss/skills/novy-spis/SKILL.md @ #415, jurisdikcia z karty klienta alebo kancelárie
  "090850b0f495950a8b0234d7ea2e2439369adbe3d0024640ab6312be16d5a601", // lawoss/skills/novy-spis/SKILL.cs.md @ #415, jurisdikce z karty klienta nebo kanceláře
  "91c98e026a8852faec982b76d67e0e4e9ff63da3254816060a1668f478eda7cd", // lawoss/skills/novy-spis/SKILL.md @ #416, priečinok nového prípadu určí CLI
  "147a8638c871ade0c1a5eb79562ef16699cff9898bf2d9bd6c5d2f8bc096dff1", // lawoss/skills/novy-spis/SKILL.cs.md @ #416, složku nové věci určí CLI
  "78f48b29b2a22e600fe9f9405fb9c9d5fd20ad08fde44a865225cd1e4e060803", // lawoss/skills/novy-spis/SKILL.md @ #416, formulár a odmietnutý názov
  "4429d5b9db24476aed15c9454b118c9dca10c82cb5c1a46fd6b7881ec15db169", // lawoss/skills/novy-spis/SKILL.cs.md @ #416, formulář a odmítnutý název
  "aab723e10fcc234db66e51f3020d498e7eb1409b30e22a81e7bd8a5f1822646e", // lawoss/skills/roztried-spis/SKILL.md @ feat/alfa-roztriedenie-spisu
  "64de8e0c8d2a02e2cce88cc66fa40a157eae8a20f35430128927f5aba2e2b62d", // lawoss/skills/roztried-spis/SKILL.cs.md @ feat/alfa-roztriedenie-spisu
  "e1dd31551fc99c2ce420e0ef98f559d9fe996554cb78c8008794dc7100b0f123", // lawoss/skills/roztried-spis/SKILL.md @ fix/alfa-roztriedenie-po-teste
  "1d9b2412ad972be0f75cba45a6bc2f2a370c48cd1eb75eab8405891a13a8d69d", // lawoss/skills/roztried-spis/SKILL.cs.md @ fix/alfa-roztriedenie-po-teste
  "152fecaf602851be77270294701c310927577193fc124c1478cee9a864f36568", // lawoss/skills/vystup-dokumentu/SKILL.md @ 617dc380 (jediná verzia)
  "abc25c4e6616b015914984d57d0da8b8a3eb7e17a509c011138da879461e4b7e", // lawoss/skills/vystup-dokumentu/SKILL.md @ fix/windows-alfa (py -3 a LibreOffice na Windows)
  "4fa112fd49acad4d7e7b587d2734edc63e0906e8ee7911f600ac39c656b137e6", // lawoss/skills/usporiadaj-spis/SKILL.md @ win/g1-okf (konflikt so zámkom vo Worde)
  "3f99167f7822742a9bfe7dbe2c14b93dc6bc03b31a36079f2dbc492731c54841", // lawoss/skills/usporiadaj-spis/SKILL.md @ win/g1-okf (Access denied: práva súboru či priečinka)
  "78766cf84f65d426c39274d59d0b6238259102b8c1798e990c0d0cb093ec6ae2", // lawoss/okf-pamat/SKILL.md @ win/g2-encoding (%TEMP% a PowerShell 5.1 pri snapshote)
  "7a41fb0ed029f7dfa500eca5043bbe04fa8f5050bae6cf078054c76e3a903d8c", // lawoss/okf-pamat/SKILL.md @ win/g2-encoding (dočasný priečinok aj ako $env:TEMP v PowerShelli)
  "709fc65bed5675058a4800f90b047a40edd0342af412445cca208663febbcd0f", // lawoss/okf-pamat/SKILL.md @ #111 (fyzické cesty, interné aliasy a oddelené granty)
  "8f915b370fe784db367a2fcb523439f083bcd2ea9141e2c5112966d18a9cc5d0", // lawoss/skills/usporiadaj-spis/SKILL.md @ #111 (alias koreňa, zákaz symlinkov dokumentov)
  "6c28a2343489363802528c4b1aa59c509856e76a0ac151b48f169f0515cfdd17", // lawoss/skills/usporiadaj-spis/SKILL.md @ feat/yolo-mode (výnimka YOLO Mode)
  "20a2bceed2679f8db5b6f672a39856d243b852a835e80405b8a48ec6d75cba88", // lawoss/skills/roztried-spis/SKILL.md @ feat/yolo-mode (výnimka YOLO Mode)
  "3f27ea3f7ac7a5f755896e30031084fee42829be934efd156e4a7d6f4f154162", // lawoss/skills/roztried-spis/SKILL.cs.md @ feat/yolo-mode (výjimka YOLO Mode)
  "6cd5b94cd7f84503b2a4307b99a72e33f52d0f670422695371987b2bee02b6e5", // lawoss/skills/usporiadaj-spis/SKILL.md @ alfa2/b1 (presun na mieste cez lawoss_files po schválení)
  "c6b4a33fd6a0519ddd8deb3d45264b2ba039622ad54d633b62206413c3f04d7f", // lawoss/skills/roztried-spis/SKILL.md @ alfa2/b1 (prehľad bez klona, presun cez lawoss_files po schválení)
  "803d68c6b9bc64ef8ed2cdd36cd2d7f897148678316817f32c5d3ea0969dad7b", // lawoss/skills/roztried-spis/SKILL.cs.md @ alfa2/b1 (přehled bez klonu, přesun přes lawoss_files po schválení)
  "16c3f1daff9050ef1d48c847cf8cc3267f05323a57879d709b29f1f0ce80a8a8", // lawoss/okf-pamat/SKILL.md @ fix/p3-citanie-bez-karty (čítanie cez lawoss_memory bez karty)
  "8204e24401305451119dc59a1995212808e3f418406de0b792f032e2a5637a06", // lawoss/okf-pamat/SKILL.md @ fix/zapis-pamate-jedna-karta (zápis cez lawoss_memory_write jednou kartou)
  "1059b88ef1966d072b168386c10862d39950f4d4e44e62529ded6a98e61fa271", // lawoss/okf-pamat/SKILL.md @ fix/pamat-klienta-lehota (poznámka klienta, lehota z pokynu advokáta, upratanie nezaradeného)
  "5afd267a149ba2ff4f52d8abbacc65a10102fe7bc582be438170dd03f7554c9c", // lawoss/skills/novy-spis/SKILL.md @ fix/alfa14-karty-suhlasu (plán raz, zápis jedným príkazom)
  "55c13cd22243621289ed1ed70566a6d98909146fa98e03ad21d651585edcfd1b", // lawoss/skills/novy-spis/SKILL.cs.md @ fix/alfa14-karty-suhlasu (plán jednou, zápis jedním příkazem)
  "98120741273a4f99e6bd2cc9b1e1ed7a160ccffcbb7947831c7933417c38695e", // lawoss/okf-pamat/SKILL.md @ fix/alfa14-karty-suhlasu (úloha s due, prípad podľa časti názvu)
  "6b58d6f3932272b2b202c017ef92fc791c0c7175de8b195b0842246be11932cb", // lawoss/skills/roztried-spis/SKILL.md @ feat/datove-schranky (.zfo z dátovej schránky má zprava.md)
  "e44054be5262968377c511cc0f0661a4432bb2c6db8a4970fe30dbf1e4e74d42", // lawoss/skills/roztried-spis/SKILL.cs.md @ feat/datove-schranky (.zfo z datové schránky má zprava.md)
  "2643129d609fce184ce9cb1cc59e195c34baa72df8145423360bd86540390ffc", // lawoss/okf-pamat/SKILL.md @ fix/okf-pamat-schvalenie-l1-l3 (koord. #115: L1/L3 len návrh, bez --approve-as a poverenia)
  "cf4d4bee43e7e7945536f7afa2eb22301980e91c7500ad54beb16ebb560de501", // lawoss/okf-pamat/SKILL.md @ feat/okf-pamat-karta-l1-l3 (koord. #115 B: L1/L3 cez lawoss_office_memory_write)
]);

/**
 * Popisy (frontmatter `description`) skillov OKF, ktoré LAWOSS pribalil. Telo SKILL.md sa pri zmene len popisu
 * nemení, takže hash vyššie ho neobnoví; nainštalovaný skill s niektorým z týchto popisov dostane aktuálny.
 * Iný popis je úprava používateľa a ostáva. Overenie alfy 12 (14. 11. 2026): /okf-pamat mal anglický popis.
 */
export const BUNDLED_OKF_SKILL_DESCRIPTIONS: ReadonlySet<string> = new Set([
  "Use when reading or writing case memory in an OKF matter folder (spis) or an explicit .lawoss/memory-profile.json workspace — recording facts, decisions, deadlines, subjects, lessons or legal authorities, and projecting them into _STATUS.md. Triggers (SK) — \"zapíš do pamäte\", \"čo vieme o spise\", \"aktualizuj _STATUS\", \"skontroluj pamäť spisu\", \"povýš poznatok\"; (CZ) — \"zapiš do paměti\", \"co víme o spisu\", \"aktualizuj _STATUS\", \"zkontroluj paměť spisu\", \"povyš poznatek\"; (EN) — \"matter memory\", \"case memory\", \"record decision\".", // lawoss/okf-pamat/SKILL.md do alfy 12 (po anglicky)
  pamatSkillBody("sk").description,
  pamatSkillBody("cs").description,
]);
