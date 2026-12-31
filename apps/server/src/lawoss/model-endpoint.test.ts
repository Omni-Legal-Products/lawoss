import { describe, expect, test } from "bun:test";
import { modelEndpoint } from "./model-endpoint.js";

describe("odtlačok adresy modelu (návrh č. 101)", () => {
  test("rovnaká adresa má rovnaký odtlačok, iná adresa iný a adresa sa z odpovede nedá prečítať", () => {
    const first = modelEndpoint("https://ai.example.com/v1/");
    expect(modelEndpoint("https://ai.example.com/v1")).toEqual(first);
    expect(modelEndpoint("https://ai.example.org/v1").endpointMark).not.toBe(first.endpointMark);
    expect(JSON.stringify(first)).not.toContain("example");
  });

  test("prihlasovacie údaje a parametre v adrese odtlačok nemenia", () => {
    expect(modelEndpoint("https://user:secret@ai.example.com/v1?key=abc")).toEqual(modelEndpoint("https://ai.example.com/v1"));
  });

  test("bez adresy alebo s poškodenou adresou nič netvrdí", () => {
    for (const value of [undefined, null, "", "  ", 5, "nie je adresa"]) expect(modelEndpoint(value)).toEqual({});
  });

  // Rovnaké adresy ako `apps/app/tests/lawoss-local-provider-timeouts.test.ts`, aby server a rozhranie hovorili to isté.
  test("miestnu adresu pozná, sieťovú a cudziu nie", () => {
    for (const url of ["http://localhost:11434/v1", "http://127.0.0.1:1234", "http://[::1]:8080", "http://mac.local:8000"]) expect({ url, local: modelEndpoint(url).localEndpoint }).toEqual({ url, local: true });
    for (const url of ["https://api.example.com", "http://192.168.1.5:11434", "https://localhost.example.com"]) expect({ url, local: modelEndpoint(url).localEndpoint }).toEqual({ url, local: false });
  });
});
