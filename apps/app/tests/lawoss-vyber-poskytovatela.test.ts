import { expect, test } from "bun:test";
import { commonProviders } from "../src/lawoss/domains/ai/provider-list";

const entry = (id: string, connected = false) => ({ id, connected });

test("bežné voľby a pripojení poskytovatelia sú prví, neznámi čakajú na rozbalenie", () => {
  const all = ["__custom_openai_compatible__", "302ai", "abacus", "anthropic", "mistral", "openai", "__local_model__"].map(id => entry(id));
  expect(commonProviders([...all, entry("groq", true)]).map(item => item.id)).toEqual(["groq", "openai", "anthropic", "mistral", "__local_model__", "__custom_openai_compatible__"]);
});

test("zoznam bez známych volieb sa nekráti", () => {
  expect(commonProviders([entry("firma-a"), entry("firma-b")]).map(item => item.id)).toEqual(["firma-a", "firma-b"]);
});
