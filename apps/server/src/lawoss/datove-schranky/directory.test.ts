import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig } from "../../types.js";
import { createPublicDirectory, OVM_DIRECTORY_URL, parsePublicDirectoryXml, PFO_DIRECTORY_URL } from "./directory.js";

const SAMPLE_OVM = `<?xml version="1.0" encoding="UTF-8"?>
<list xmlns="http://seznam.gov.cz/ovm/datafile/seznam_ds/v1">
  <box>
    <id>xy98765</id>
    <type>OVM</type>
    <name><person><firstName></firstName><lastName></lastName></person><tradeName>Městský soud v Praze</tradeName></name>
    <ico>00024465</ico>
    <address><city>Praha 2</city><street>Spálená</street><cp>6</cp><co>2</co><ce></ce><zip>12000</zip><fullAddress></fullAddress></address>
    <ovm>true</ovm>
  </box>
  <box>
    <id>soudbr1</id>
    <type>OVM</type>
    <name><person><firstName></firstName><lastName></lastName></person><tradeName>Krajský soud v Brně &amp; pobočka</tradeName></name>
    <ico>00024999</ico>
    <address><city>Brno</city><street>Rooseveltova</street><cp>16</cp><co></co><ce></ce><zip>60195</zip></address>
    <ovm>true</ovm>
  </box>
</list>`;

const SAMPLE_PFO = `<?xml version="1.0" encoding="UTF-8"?>
<list xmlns="http://seznam.gov.cz/ovm/datafile/seznam_ds/v1">
  <box>
    <id>adv1111</id>
    <type>PFO</type>
    <name><person><firstName>Vojtěch</firstName><lastName>Říha</lastName></person><tradeName>JUDr. Vojtěch Říha, advokát</tradeName></name>
    <ico>12345678</ico>
    <address><city>Praha 5</city><street>Moulíkova</street><cp>2239</cp><co>3</co><ce></ce><zip>15000</zip></address>
    <ovm>false</ovm>
  </box>
</list>`;

function makeConfig(dir: string): ServerConfig {
  return { configPath: join(dir, "config.json") } as ServerConfig;
}

test("parsePublicDirectoryXml parses OVM and PFO entries, addresses, and XML entities", () => {
  const ovm = parsePublicDirectoryXml(SAMPLE_OVM, "OVM");
  expect(ovm).toEqual([
    {
      id: "xy98765",
      name: "Městský soud v Praze",
      ic: "00024465",
      type: "OVM",
      address: "Spálená 6/2, 12000 Praha 2",
      publicAuthority: true,
    },
    {
      id: "soudbr1",
      name: "Krajský soud v Brně & pobočka",
      ic: "00024999",
      type: "OVM",
      address: "Rooseveltova 16, 60195 Brno",
      publicAuthority: true,
    },
  ]);

  const pfo = parsePublicDirectoryXml(SAMPLE_PFO, "PFO");
  expect(pfo).toEqual([
    {
      id: "adv1111",
      name: "JUDr. Vojtěch Říha, advokát",
      ic: "12345678",
      type: "PFO",
      address: "Moulíkova 2239/3, 15000 Praha 5",
      publicAuthority: false,
      personName: "Vojtěch Říha",
    },
  ]);
});

test("createPublicDirectory downloads once with single-flight, persists to disk, and searches diacritics-insensitively", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ds-dir-"));
  let fetches = 0;
  try {
    const config = makeConfig(dir);
    let clock = 1_700_000_000_000;
    const directory = createPublicDirectory(config, {
      now: () => clock,
      fetcher: async (url) => {
        fetches += 1;
        if (url === OVM_DIRECTORY_URL) return SAMPLE_OVM;
        if (url === PFO_DIRECTORY_URL) return SAMPLE_PFO;
        throw new Error(`Unexpected url ${url}`);
      },
    });

    const [court, lawyer] = await Promise.all([
      directory.search("mestsky soud praze", 5),
      directory.search("riha advokat", 5),
    ]);
    expect(fetches).toBe(2);
    expect(court.source).toBe("fresh");
    expect(court.boxes[0]?.id).toBe("xy98765");
    expect(lawyer.boxes[0]?.id).toBe("adv1111");

    const byIc = await directory.search("12345678", 5);
    expect(byIc.source).toBe("cache");
    expect(byIc.boxes[0]?.id).toBe("adv1111");

    // Nová instance načte uložený gzip ze disku bez síťového volání.
    const reloaded = createPublicDirectory(config, {
      now: () => clock + 1000,
      fetcher: async () => { throw new Error("offline"); },
    });
    const offline = await reloaded.search("xy98765", 5);
    expect(offline.source).toBe("cache");
    expect(offline.boxes[0]?.name).toBe("Městský soud v Praze");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createPublicDirectory degrades gracefully when offline with empty disk cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ds-dir-offline-"));
  try {
    const directory = createPublicDirectory(makeConfig(dir), {
      fetcher: async () => { throw new Error("network down"); },
    });
    const result = await directory.search("soud", 10);
    expect(result).toEqual({ boxes: [], updatedAt: null, stale: true, source: "unavailable" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
