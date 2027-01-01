import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { parseOtsl, readBlocks, truncateRepetitiveContent, type VlRequest } from "./vl-blocks.js";
import { fillPolygon, layoutPolygons } from "./vl-outlines.js";

// Expected values come from PaddleX's Python code with OpenCV 5.0 and Python's random module.
const page = async (width: number, height: number, color: string) => {
  const canvas = createCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return { pageNumber: 1, mimeType: "image/png" as const, width, height, data: new Uint8Array(await canvas.encode("png")) };
};

test("polygon fills and layout outlines match OpenCV and PaddleX", async () => {
  const rows = (mask: Uint8Array) => Array.from({ length: 20 }, (_, y) => mask.subarray(y * 20, y * 20 + 20).join(""));
  const triangle = new Uint8Array(400);
  fillPolygon(triangle, 20, 20, [[2, 3], [17, 5], [8, 18]]);
  expect(rows(triangle)).toEqual(["00000000000000000000", "00000000000000000000", "00000000000000000000", "00111100000000000000",
    "00111111111111000000", "00011111111111111100", "00011111111111111000", "00001111111111111000", "00001111111111110000",
    "00001111111111100000", "00000111111111100000", "00000111111111000000", "00000011111110000000", "00000011111100000000",
    "00000011111100000000", "00000001111000000000", "00000001110000000000", "00000000110000000000", "00000000100000000000", "00000000000000000000"]);
  const clipped = new Uint8Array(400);
  fillPolygon(clipped, 20, 20, [[-5, 2], [25, 8], [10, 25]]);
  expect(rows(clipped)).toEqual(["00000000000000000000", "00000000000000000000", "00000000000000000000", "11100000000000000000",
    "11111111000000000000", "11111111111100000000", "11111111111111111000", "11111111111111111111", "11111111111111111111",
    "11111111111111111111", "01111111111111111111", "01111111111111111111", "00111111111111111111", "00011111111111111111",
    "00011111111111111111", "00001111111111111110", "00000111111111111100", "00000011111111111100", "00000011111111111000", "00000001111111110000"]);

  // An L-shaped layout mask in a larger block keeps its outline; everything outside it is whitened.
  const bits = new Uint8Array(5000);
  for (let y = 25; y < 125; y++) for (let x = 25; x < 125; x++) {
    if (y < 75 || x < 60) bits[(y * 200 + x) >> 3]! |= 128 >> ((y * 200 + x) & 7);
  }
  const mask = Buffer.from(bits).toString("base64");
  expect(layoutPolygons([{ px: [100, 100, 600, 600], mask }], 800, 800)).toEqual([[[100, 499], [239, 499], [240, 299], [499, 299], [499, 100], [100, 100]]]);
  let dark = 0;
  await readBlocks({ ...await page(800, 800, "black"), blocks: [{ label: "text", box: { x: 0.125, y: 0.125, width: 0.625, height: 0.625 }, mask }] }, [], async request => {
    const image = await loadImage(Buffer.from(request.image)), canvas = createCanvas(image.width, image.height), context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    for (let i = 0; i < data.length; i += 4) if (data[i] === 0) dark++;
    return { text: "", cut: false };
  });
  // After Paddle's resize to 504x504 (PIL bicubic gives the same count).
  expect(dark).toBe(109585);
});

test("table tokens and repetition trimming follow PaddleX", () => {
  expect(parseOtsl("<fcel>A<lcel><fcel>B<nl><fcel>C<fcel>D<fcel>E<nl>")).toEqual({ rows: 2, columns: 3, cells: [
    { row: 0, column: 0, rowSpan: 1, columnSpan: 2, text: "A" }, { row: 0, column: 2, rowSpan: 1, columnSpan: 1, text: "B" },
    { row: 1, column: 0, rowSpan: 1, columnSpan: 1, text: "C" }, { row: 1, column: 1, rowSpan: 1, columnSpan: 1, text: "D" },
    { row: 1, column: 2, rowSpan: 1, columnSpan: 1, text: "E" }] });
  expect(parseOtsl("<fcel>Name<fcel>Amount<nl><fcel>Fee<ucel>\n<nl><fcel>Total<fcel>12<nl>")).toEqual({ rows: 3, columns: 2, cells: [
    { row: 0, column: 0, rowSpan: 1, columnSpan: 1, text: "Name" }, { row: 0, column: 1, rowSpan: 2, columnSpan: 1, text: "Amount" },
    { row: 1, column: 0, rowSpan: 1, columnSpan: 1, text: "Fee" }, { row: 2, column: 0, rowSpan: 1, columnSpan: 1, text: "Total" },
    { row: 2, column: 1, rowSpan: 1, columnSpan: 1, text: "12" }] });
  expect(parseOtsl("<fcel>x<fcel><nl><ecel><fcel>y").cells.map(cell => cell.text)).toEqual(["x", "", "", "y"]);
  expect(truncateRepetitiveContent("ab".repeat(30), 50)).toBe("ab");
  expect(truncateRepetitiveContent(Array(12).fill("same line").join("\n"), 50)).toBe("same line");
  expect(truncateRepetitiveContent(`Hello world, ${"xyzxyzxy".repeat(12)}`, 50)).toBe("Hello world, ");
});

test("blocks and missed lines are read in order and assembled like PaddleOCR-VL", async () => {
  const box = (x0: number, y0: number, x1: number, y1: number) => ({ x: x0 / 400, y: y0 / 200, width: (x1 - x0) / 400, height: (y1 - y0) / 200 });
  const blocks = [
    { label: "table", box: box(0, 0, 400, 120) },
    { label: "image", box: box(10, 10, 40, 40) }, { label: "image", box: box(100, 10, 140, 50) }, { label: "image", box: box(200, 10, 250, 60) },
    // The layout model is unsure and the line detector found nothing here: not read.
    { label: "text", box: box(0, 150, 200, 190), confidence: 0.3 },
    { label: "display_formula", box: box(250, 125, 390, 150) },
  ];
  const seen: VlRequest[] = [];
  const result = await readBlocks({ ...await page(400, 200, "white"), blocks }, [box(250, 160, 390, 180)], async request => {
    seen.push(request);
    // The table, the three pictures by width, the formula and the line outside every block.
    const answers = ["<fcel>[F2]<fcel>[F3]<fcel>[F4]<nl>", "w30", "w40", "w50", "\\[x^2\\]", "w140"];
    return { text: answers[seen.length - 1]!, cut: false };
  });
  expect(seen.map(({ prompt, limit }) => [prompt, limit])).toEqual([["Table Recognition:", 4096], ["OCR:", 4096], ["OCR:", 4096], ["OCR:", 4096], ["Formula Recognition:", 4096], ["OCR:", 512]]);
  // Python's random.Random(1024) numbers the three pictures 4, 3 and 2.
  expect(result.regions.map(region => region.text)).toEqual(["[image] w50 | [image] w40 | [image] w30", " $$ x^2 $$ ", "w140"]);
  expect(result.regions[0]!.table?.cells.map(cell => cell.text)).toEqual(["[image] w50", "[image] w40", "[image] w30"]);
  expect(result.truncated).toBe(false);
});

test("without layout blocks only detected lines are read, and a blank page needs no model call", async () => {
  const blank = { ...await page(400, 200, "white"), blocks: [] };
  let calls = 0;
  const empty = await readBlocks(blank, [], async () => { calls++; return { text: "", cut: false }; });
  expect([calls, empty.text, empty.regions]).toEqual([0, "", []]);
  const missed = await readBlocks(blank, [{ x: 0.1, y: 0.1, width: 0.5, height: 0.1 }], async ({ limit }) => ({ text: `line ${limit}`, cut: false }));
  expect(missed.text).toBe("line 512");
});

test("stacked columns, formula trimming and missed lines preserve the original fixture pixels", async () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x: x / 1000, y: y / 260, width: width / 1000, height: height / 260 });
  const blocks = [
    { label: "text", box: box(24, 20, 240, 80) }, { label: "text", box: box(276, 16, 260, 100) },
    { label: "text", box: box(542, 28, 330, 90) }, { label: "display_formula", box: box(88, 124, 740, 65) },
  ];
  const data = await readFile(new URL("../../resources/ocr/test-page.png", import.meta.url));
  const hashes: string[] = [];
  let next = 0;
  const result = await readBlocks({ pageNumber: 1, mimeType: "image/png", data, width: 1000, height: 260, blocks },
    [box(10, 203, 960, 46)], async request => {
      const index = next++;
      const image = await loadImage(Buffer.from(request.image)), context = createCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      hashes[index] = createHash("sha256").update(context.getImageData(0, 0, image.width, image.height).data).digest("hex");
      return { text: String(index), cut: false };
    });
  // Uncompressed RGBA from the original eager implementation, independent of PNG compression.
  expect(hashes).toEqual([
    "79e4d119de9ec9399aab1db8d106272d7019ccca164d1757fe62deb32ceea21f",
    "e23da8816db9d1149c9288dd514c06149e2bf4734614627fa69c1b10314f20f2",
    "24e7148bf81426b8523b559bdd45e3791ca641f815ffddbaad3df99910917c90",
  ]);
  expect(result.text).toBe("0\n1\n2");
  expect(result.regions.map(region => region.box)).toEqual([box(24, 16, 848, 102), blocks[3]!.box, box(10, 203, 960, 46)]);
});

test("a free reader pulls one crop at a time and late answers keep their original positions", async () => {
  const blocks = Array.from({ length: 5 }, (_, i) => ({ label: "text", box: { x: 0.1, y: i * 0.18, width: 0.8, height: 0.12 } }));
  const input = { ...await page(300, 400, "black"), blocks };
  const canvas = createCanvas(1, 1), prototype: typeof canvas = Object.getPrototypeOf(canvas);
  const encodes = spyOn(prototype, "encode");
  let resume = () => {}, started = 0, initialEncodes = 0;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  try {
    const result = await readBlocks(input, [{ x: 0.1, y: 0.89, width: 0.8, height: 0.05 }], async request => {
      const index = started++;
      if (index === 0) await gate;
      if (index === 1) initialEncodes = encodes.mock.calls.length;
      if (index === 2) resume();
      return { text: "crop " + index, cut: request.limit === 512 };
    });
    expect(initialEncodes).toBe(2);
    expect(result.text).toBe("crop 0\ncrop 1\ncrop 2\ncrop 3\ncrop 4");
    expect(result.truncated).toBeFalse();
    expect(encodes).toHaveBeenCalledTimes(6);
  } finally { resume(); encodes.mockRestore(); }
});

test("failed or cancelled reads stop encoding and drain the sibling slot", async () => {
  const blocks = Array.from({ length: 6 }, (_, i) => ({ label: "paragraph_title", box: { x: 0.1, y: i * 0.15, width: 0.8, height: 0.1 } }));
  const input = { ...await page(300, 400, "white"), blocks };
  for (const cancel of [false, true]) {
    const canvas = createCanvas(1, 1), prototype: typeof canvas = Object.getPrototypeOf(canvas);
    const encodes = spyOn(prototype, "encode");
    const controller = new AbortController(), failure = new Error("stop");
    let started = 0, drained = false;
    try {
      const result = readBlocks(input, [], async (_, signal) => {
        if (++started === 1) {
          await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
          drained = true;
          throw new Error("secondary");
        }
        if (cancel) controller.abort(failure);
        else throw failure;
        return { text: "", cut: false };
      }, controller.signal);
      await expect(result).rejects.toBe(failure);
      expect(drained).toBeTrue();
      expect(started).toBe(2);
      expect(encodes).toHaveBeenCalledTimes(2);
    } finally { controller.abort(); encodes.mockRestore(); }
  }
});
