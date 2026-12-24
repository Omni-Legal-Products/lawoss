/**
 * Výber poskytovateľa AI: engine ich pozná vyše 200 a zoznam bol podľa abecedy, takže prvé boli „302.AI“ a „Abacus“
 * a „Lokálny model“ úplne posledný. Najprv sa ukážu bežné voľby a pripojení, ostatní po rozbalení; hľadanie ide vo všetkých.
 */
const COMMON = ["openai", "anthropic", "google", "mistral", "azure", "openrouter", "__local_model__", "__custom_openai_compatible__"];

export function commonProviders<Entry extends { id: string; connected: boolean }>(entries: readonly Entry[]): Entry[] {
  const common = COMMON.flatMap(id => entries.filter(entry => entry.id === id));
  // Bez známych volieb (napr. poskytovatelia len od organizácie) sa nič neskrýva.
  if (!common.length) return [...entries];
  return [...entries.filter(entry => entry.connected && !COMMON.includes(entry.id)), ...common];
}
