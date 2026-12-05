import { describe, expect, test } from "bun:test";
import { dedupeNames } from "../src/attachments.js";
import { ATTACHMENT_FORMATS, attachmentFormat, safeAttachmentName } from "../src/index.js";

describe("attachment allow-list", () => {
  test("accepts formats from the decree regardless of case", () => {
    for (const name of ["a.PDF", "b.docx", "c.isdocx", "d.ZFO", "e.shp", "f.tiff", "g.edi"]) {
      expect(attachmentFormat(name)?.source).toBe("decree");
    }
  });

  test("rejects executables and extensionless names", () => {
    for (const name of ["a.exe", "b.js", "c.bat", "d", ".pdf", "e.pdf.exe", "constructor", "f.__proto__"]) {
      expect(attachmentFormat(name)).toBeNull();
    }
  });

  test("formats not confirmed against the decree are marked unverified", () => {
    const unverified = Object.entries(ATTACHMENT_FORMATS)
      .filter(([, format]) => format.source === "unverified")
      .map(([extension]) => extension)
      .sort();
    expect(unverified).toEqual(["asice", "asics", "csv", "dxf", "mp4", "odg", "sce", "zip"]);
  });
});

describe("safeAttachmentName", () => {
  test("strips path components", () => {
    expect(safeAttachmentName("../../etc/passwd.txt")).toBe("passwd.txt");
    expect(safeAttachmentName("C:\\Users\\x\\rozsudek.pdf")).toBe("rozsudek.pdf");
    expect(safeAttachmentName("/abs/path/a.pdf")).toBe("a.pdf");
  });

  test("removes control characters, NUL and shell-hostile characters", () => {
    expect(safeAttachmentName("a\u0000b\u001fc.pdf")).toBe("a_b_c.pdf");
    expect(safeAttachmentName('x<y>:"z|?*.txt')).toBe("x_y___z___.txt");
  });

  test("never returns an empty or dot-only name", () => {
    expect(safeAttachmentName("")).toBe("attachment_0");
    expect(safeAttachmentName(null, 3)).toBe("attachment_3");
    expect(safeAttachmentName("..")).toBe("attachment_0");
    expect(safeAttachmentName("   ")).toBe("attachment_0");
    expect(safeAttachmentName("../")).toBe("attachment_0");
  });

  test("neutralises hidden files and Windows reserved names", () => {
    expect(safeAttachmentName(".zshrc")).toBe("zshrc");
    expect(safeAttachmentName("CON.txt")).toBe("_CON.txt");
    expect(safeAttachmentName("nul")).toBe("_nul");
    expect(safeAttachmentName("name.pdf. ")).toBe("name.pdf");
  });

  test("bounds very long names and keeps the extension", () => {
    const result = safeAttachmentName(`${"a".repeat(1000)}.pdf`);
    expect(result.length).toBeLessThanOrEqual(255);
    expect(result.endsWith(".pdf")).toBe(true);
  });

  test("bounds names by UTF-8 bytes so a counter still fits, without splitting a character", () => {
    const bytes = (name: string) => Buffer.byteLength(name, "utf8");
    for (const stem of ["č".repeat(300), "😀".repeat(100), `${"a".repeat(199)}ž`]) {
      const name = safeAttachmentName(`${stem}.pdf`);
      expect(bytes(name)).toBeLessThanOrEqual(200);
      expect(name).toEndWith(".pdf");
      expect(name).not.toContain("\ufffd");
      expect(Buffer.from(name, "utf8").toString("utf8")).toBe(name);
      expect(bytes(dedupeNames([name, name, name])[2] ?? "")).toBeLessThanOrEqual(255);
    }
  });

  test("keeps ordinary Czech names intact", () => {
    expect(safeAttachmentName("Usnesení č. 12 – příloha.pdf")).toBe("Usnesení č. 12 – příloha.pdf");
  });
});

test("an attachment name with bidi or line-separator characters is shown and sent the same way", () => {
  const name = safeAttachmentName("faktura\u202Efdp\u2028.exe.pdf");
  expect(name).not.toMatch(/[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  expect(name.endsWith(".pdf")).toBe(true);
});
