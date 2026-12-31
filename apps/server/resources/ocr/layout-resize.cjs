// Planar RGB input for PP-DocLayoutV3. Keep the coefficients and accumulation order
// identical across both implementations. Changing the tensor changes OCR evidence.
const { createHash } = require("node:crypto");
const { readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");

const side = 800;
const plane = side * side;
const tile = 8;
const maxWidth = 20000;
const sha256 = "d6b1364d503434699a6c2dfab632e242fd9c94eb69612763fd75f25a3ad687a1";

function cubic(x) {
  const a = -0.75, distance = Math.abs(x);
  if (distance <= 1) return (a + 2) * distance ** 3 - (a + 3) * distance ** 2 + 1;
  if (distance < 2) return a * distance ** 3 - 5 * a * distance ** 2 + 8 * a * distance - 4 * a;
  return 0;
}

// OpenCV INTER_CUBIC: half-pixel centers, edge replication, 8-bit output before /255.
function axis(length) {
  const positions = new Uint32Array(4 * side), weights = new Float64Array(4 * side);
  for (let output = 0; output < side; output++) {
    const source = (output + 0.5) * length / side - 0.5;
    const base = Math.floor(source);
    for (let index = 0; index < 4; index++) {
      const position = base + index - 1;
      positions[4 * output + index] = Math.max(0, Math.min(length - 1, position));
      weights[4 * output + index] = cubic(source - position);
    }
  }
  return { positions, weights };
}

function scale(value) {
  return Math.max(0, Math.min(255, Math.round(value))) / 255;
}

function resizeRgbJs(pixels, width, height) {
  const xs = axis(width), ys = axis(height), output = new Float32Array(3 * plane);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    let r = 0, g = 0, b = 0;
    for (let i = 4 * y; i < 4 * y + 4; i++) {
      const row = ys.positions[i] * width;
      const wy = ys.weights[i];
      for (let j = 4 * x; j < 4 * x + 4; j++) {
        const offset = (row + xs.positions[j]) * 4;
        const weight = wy * xs.weights[j];
        r += pixels[offset] * weight;
        g += pixels[offset + 1] * weight;
        b += pixels[offset + 2] * weight;
      }
    }
    const at = y * side + x;
    output[at] = scale(r);
    output[at + plane] = scale(g);
    output[at + 2 * plane] = scale(b);
  }
  return output;
}

function loadKernel() {
  const file = join(__dirname, "layout.wasm");
  if (statSync(file).size !== 20312) throw new Error("Invalid layout module size");
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("Invalid layout module digest");
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw new Error("Unexpected layout module imports");
  const kernel = new WebAssembly.Instance(module).exports;
  // The first export allocates all buffers once. No allocation or growth inside resize.
  const base = kernel.input();
  const memory = kernel.memory.buffer;
  const input = new Uint8Array(memory, base, tile * 4 * maxWidth * 4);
  const positions = new Uint32Array(memory, kernel.positions(), side * 4);
  const wx = new Float64Array(memory, kernel.wx(), side * 4);
  const wy = new Float64Array(memory, kernel.wy(), tile * 4);
  const out = new Float32Array(memory, kernel.output(), tile * side * 3);
  return (pixels, width, height) => {
    const xs = axis(width), ys = axis(height), output = new Float32Array(3 * plane);
    positions.set(xs.positions);
    wx.set(xs.weights);
    const stride = width * 4;
    for (let y = 0; y < side; y += tile) {
      // Each output row needs four source rows. Never stage a second full page.
      wy.set(ys.weights.subarray(y * 4, (y + tile) * 4));
      for (let row = 0; row < tile * 4; row++) {
        const offset = ys.positions[y * 4 + row] * stride;
        input.set(pixels.subarray(offset, offset + stride), row * stride);
      }
      if (kernel.resize(width) !== 1) throw new WebAssembly.RuntimeError("Incomplete layout tile");
      for (let channel = 0; channel < 3; channel++) {
        const start = channel * tile * side;
        output.set(out.subarray(start, start + tile * side), channel * plane + y * side);
      }
    }
    // The worker stays alive between pages. Only the returned tensor remains in use.
    input.fill(0, 0, tile * 4 * stride);
    out.fill(0);
    return output;
  };
}

function createLayoutResizer() {
  let resize;
  return {
    backend: () => !resize ? "uninitialized" : resize === resizeRgbJs ? "js" : "wasm",
    resizeRgb(pixels, width, height) {
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
          width > maxWidth || height > 20000 || width * height > 40000000 ||
          !(pixels instanceof Uint8ClampedArray || pixels instanceof Uint8Array) ||
          pixels.length !== width * height * 4) throw new Error("Invalid layout pixels");
      if (!resize) {
        try { resize = loadKernel(); }
        catch { resize = resizeRgbJs; }
      }
      try { return resize(pixels, width, height); }
      catch (error) {
        if (resize === resizeRgbJs || !(error instanceof WebAssembly.RuntimeError)) throw error;
        // A trapped instance may contain a partially written tile. Recompute the whole page.
        resize = resizeRgbJs;
        return resize(pixels, width, height);
      }
    },
  };
}

module.exports = { createLayoutResizer, resizeRgbJs };
