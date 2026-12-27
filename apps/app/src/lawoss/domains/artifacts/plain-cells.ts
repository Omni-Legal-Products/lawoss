import { AfterSpaceCommand } from "@univerjs/preset-sheets-core";

/**
 * Bunka tabuľky je obyčajný text. Univer by z napísaného „1. 2. 2025“ alebo „a) text“ spravil zoznam
 * a celý zošit by sa potom nedal uložiť. Pravidlo s vyššou prioritou necháva text tak, ako ho advokát napísal.
 */
export const plainCellText = { id: AfterSpaceCommand.id, match: () => true, getMutations: () => [], priority: 1 };
