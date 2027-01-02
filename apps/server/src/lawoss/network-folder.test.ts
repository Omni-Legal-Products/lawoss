import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNetworkFolder, isNetworkSource, isUncPath } from "./network-folder.js";

const df = (source: string) => `Filesystem 1024-blocks Used Available Capacity Mounted on\n${source} 1000 400 600 40% /Volumes/Spisy klientov\n`;

test("sieťový disk sa pozná podľa zdroja zväzku", () => {
  for (const source of ["//jan@fs01/Spisy", "//fs01/Spisy%20klientov", "fs01:/export/spisy", "jan@fs01:/spisy", "https://dav.example.com/spisy"])
    expect(isNetworkSource(df(source))).toBe(true);
  for (const source of ["/dev/disk3s5", "/dev/mapper/vg-root", "overlay", "tmpfs", "map auto_home"])
    expect(isNetworkSource(df(source))).toBe(false);
  expect(isNetworkSource("")).toBeNull();
});

test("UNC cesta je sieťová, dlhá lokálna cesta nie", () => {
  for (const path of ["\\\\fs01\\Spisy", "\\\\?\\UNC\\fs01\\Spisy"]) expect(isUncPath(path)).toBe(true);
  for (const path of ["C:\\Spisy", "\\\\?\\C:\\Spisy", "/Volumes/Spisy"]) expect(isUncPath(path)).toBe(false);
});

test("lokálny priečinok nie je sieťový, nedostupný sa berie ako sieťový", async () => {
  expect(await isNetworkFolder(tmpdir())).toBe(false);
  expect(await isNetworkFolder(join(tmpdir(), "lawoss-neexistuje", "spis"))).toBe(true);
});
