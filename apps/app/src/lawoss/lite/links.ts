/** Trasy LAWOSS-lite. Věc se vybírá parametrem `?vec=<cesta>` jako u pro detailu spisu. */
export const LITE_TODAY_PATH = "/dnes";
export const LITE_CLIENTS_PATH = "/klienti";
export const LITE_MATTER_PATH = "/vec";
/** Podrobný zoznam „Na zaradenie“; Dnes ukazuje len počet (rozhodnutie MČ 23. 10. 2026). */
export const LITE_INPUTS_PATH = "/na-zaradenie";
/** Pamäť kancelárie, klientov a prípadov (nápad #68, MČ 11. 12. 2026). */
export const MEMORY_PATH = "/pamat";
/** Nová vec cez ten istý formulár s náhľadom a potvrdením ako bočný panel (nie technický Nový spis). */
export const NEW_MATTER_PATH = "/welcome?continue=matter";
/** Nový klient cez ten istý tok ako úvodná obrazovka; viditeľné tlačidlo „Pridať klienta“ na stránke Klienti. */
export const NEW_CLIENT_PATH = "/welcome?continue=client";
/** Pripojiť priečinok (klient, prax, vec) cez obrazovku „Toto som našiel“ (spec 2026-10-08). */
export const ADD_FOLDER_PATH = "/welcome?continue=folder";
/** Staré meno pre tlačidlá „Pripojiť existujúci priečinok klienta“; vedie na ten istý tok. */
export const ATTACH_EXISTING_CLIENT_PATH = ADD_FOLDER_PATH;
/** „Usporiadať podľa OKF“ pre už pripojený priečinok: rovno obrazovka „Toto som našiel“. */
export const organizeFolderLink = (root: string): string => `${ADD_FOLDER_PATH}&root=${encodeURIComponent(root)}`;

export const liteMatterLink = (path: string): string => `${LITE_MATTER_PATH}?vec=${encodeURIComponent(path)}`;

/**
 * Úloha aplikácie (Nová úloha) v natívnom paneli Úlohy. Trasa `/tasks` parameter úlohy nečíta: konkrétnu úlohu
 * otvorí `openAppTask` (requestTasksPane) pri kliknutí na odkaz.
 */
export const APP_TASKS_PATH = "/tasks";

/** Prehľad jedného klienta na stránke Klienti a veci (`?klient=<kľúč skupiny>`, kľúč z `groupByClient`). */
export const clientOverviewLink = (key: string): string => `${LITE_CLIENTS_PATH}?klient=${encodeURIComponent(key)}`;

/** Odkaz na konkrétnu lehotu v detaile veci: otvorí vec, posunie sa na lehotu a krátko ju zvýrazní. */
export const liteDeadlineLink = (path: string, recordId: string, date: string): string =>
  `${liteMatterLink(path)}&lehota=${encodeURIComponent(`${recordId}@${date}`)}`;

/** Register lehôt (`/lehoty`); `?klient=<id priečinka>` ho obmedzí na veci jedného klienta (bočný panel, Domov klienta). */
export const LEHOTY_PATH = "/lehoty";
export const clientDeadlinesLink = (workspaceId: string): string => `${LEHOTY_PATH}?klient=${encodeURIComponent(workspaceId)}`;

/** Knihovna a čtečka otevřených právních komentářů (`/komentare`). */
export const COMMENTARY_PATH = "/komentare";
export const commentaryLink = (repo?: string, provisionKey?: string): string => {
  if (!repo) return COMMENTARY_PATH;
  const params = new URLSearchParams();
  params.set("zakon", repo);
  if (provisionKey) params.set("p", provisionKey);
  return `${COMMENTARY_PATH}?${params.toString()}`;
};

/** Pošta datových schránek (`/datove-schranky`): přijaté a odeslané zprávy připojených schránek. */
export const DATA_BOX_MAIL_PATH = "/datove-schranky";
