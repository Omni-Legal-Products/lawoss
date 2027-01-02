const UNITS = new Map([["", 1], ["k", 1_000], ["m", 1_000_000]]);

/**
 * Počet tokenov z poľa vo formulári. Prijme aj „128 000“, „128.000“ a „128k“, lebo tak ich uvádzajú poskytovatelia.
 * Prázdne alebo nejasné pole je `null`: bez limitu je lepšie ako 128 tokenov namiesto 128 tisíc.
 */
export function parseTokenCount(value: string): number | null {
  const [, digits = "", unit = ""] = /^([\d.,]+)([km]?)$/i.exec(value.replace(/[\s_']/g, "")) ?? [];
  const scale = UNITS.get(unit.toLowerCase()) ?? 1;
  const plain = /^\d{1,3}(?:[.,]\d{3})+$/.test(digits) ? digits.replace(/[.,]/g, "") : scale > 1 ? digits.replace(",", ".") : digits;
  const count = /^\d+(?:\.\d+)?$/.test(plain) ? Number(plain) * scale : 0;
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}
