/**
 * Všetky jazyky naraz a synchrónne: testy, náhľady, Word doplnok, plávajúce okno a worker tabuliek.
 * Hlavné okno tento súbor neimportuje, načíta len používaný jazyk (`loadLanguage` v `src/i18n`).
 */
import { registerTranslations } from "../../i18n";
import cs from "./packs/cs";
import de from "./packs/de";
import en from "./packs/en";
import sk from "./packs/sk";

registerTranslations("en", en);
registerTranslations("de", de);
registerTranslations("sk", sk);
registerTranslations("cs", cs);
