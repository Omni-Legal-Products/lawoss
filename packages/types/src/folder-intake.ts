export type IntakeCase = { title: string; source: string; phase?: string; next_step?: string };
/** `helper`: súbor, ktorý si LAWOSS zapisuje sám (karta, pokyny, pamäť); nie je dokumentom klienta. */
export type IntakeFile = { path: string; state: "indexed" | "partial" | "unreadable" | "unsupported"; hash?: string; excerpt?: string; helper?: true;
  /** Posledná zmena súboru na disku (ms). */
  modified?: number };
export type FolderIntake = {
  run: string;
  state: "scanning" | "ready" | "failed";
  files: number;
  folders: number;
  indexed: number;
  partial: number;
  skipped: number;
  issues: string[];
  sources: IntakeFile[];
  cases: IntakeCase[];
  suggestions: IntakeCase[];
  registered: number;
  outside: boolean;
  /** Priečinok, ktorý sa práve číta (len `scanning`). */
  current?: string;
};
