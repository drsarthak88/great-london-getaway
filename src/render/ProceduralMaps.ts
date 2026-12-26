import { mulberry32 } from '../utils/random';

/**
 * Pure procedural texture generators (no DOM, no WebGL), so they are unit-testable.
 * Everything tiles seamlessly: noise lattices wrap at the texture edge.
 */

/** Tileable value noise: `period` lattice cells across a `size` x `size` image. 0..1. */
export function valueNoise(size: number, period: number, seed: number): Float32Array {
  const rnd = mulberry32(seed);
  const lattice = new Float32Array(period * period);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rnd();
  const out = new Float32Array(size * size);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * period;
    const y0 = Math.floor(fy);
    const ty = smooth(fy - y0);
    const y1 = (y0 + 1) % period;
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * period;
      const x0 = Math.floor(fx);
      const tx = smooth(fx - x0);
      const x1 = (x0 + 1) % period;
      const a = lattice[y0 * period + x0];
      const b = lattice[y0 * period + x1];
      const c = lattice[y1 * period + x0];
      const d = lattice[y1 * period + x1];
      out[y * size + x] = a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    }
  }
  return out;
}

/** Fractal (fBm) tileable noise, normalised to 0..1. */
export function fbm(size: number, basePeriod: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const n = valueNoise(size, basePeriod << o, seed + o * 101);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp;
    amp *= 0.5;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < out.length; i++) {
    out[i] /= total;
    lo = Math.min(lo, out[i]);
    hi = Math.max(hi, out[i]);
  }
  const span = hi - lo || 1;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / span;
  return out;
}

/**
 * Brick courses as a height field (1 = brick face, 0 = mortar), `rows` courses of
 * `cols` bricks, every other course offset by half a brick. Brick faces get a little
 * noise and rounded edges so the normal map catches light on every brick's edge.
 * Returns height plus a per-pixel brick tint (-1..1) for colour variation.
 */
export function brickField(size: number, rows: number, cols: number, seed: number): { height: Float32Array; tint: Float32Array } {
  const rnd = mulberry32(seed);
  const tints = new Float32Array(rows * cols);
  for (let i = 0; i < tints.length; i++) tints[i] = rnd() * 2 - 1;
  const grain = fbm(size, 8, 3, seed + 7);
  const height = new Float32Array(size * size);
  const tint = new Float32Array(size * size);
  const mortar = 0.09;
  for (let y = 0; y < size; y++) {
    const v = (y / size) * rows;
    const row = Math.floor(v);
    const fv = v - row;
    for (let x = 0; x < size; x++) {
      let u = (x / size) * cols + (row % 2 ? 0.5 : 0);
      const col = Math.floor(u) % cols;
      u -= Math.floor(u);
      // Distance to the nearest mortar line, in brick-height units.
      const du = Math.min(u, 1 - u) * (rows / cols) * 2;
      const dv = Math.min(fv, 1 - fv);
      const d = Math.min(du * 0.5, dv);
      const edge = Math.min(1, Math.max(0, (d - mortar * 0.5) / (mortar * 0.9)));
      const i = y * size + x;
      height[i] = edge * edge * (3 - 2 * edge) * (0.85 + 0.15 * grain[i]);
      tint[i] = tints[row * cols + col];
    }
  }
  return { height, tint };
}

/** Tileable height field to a tangent-space normal map (RGBA bytes, +Y up in the image). */
export function heightToNormal(height: Float32Array, size: number, strength: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const h = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      // Image rows go down, texture v goes up.
      const dy = (h(x, y - 1) - h(x, y + 1)) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * size + x) * 4;
      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Pack up to four 0..1 fields into RGBA bytes. */
export function packChannels(size: number, r: Float32Array, g?: Float32Array, b?: Float32Array, a?: Float32Array): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = Math.round(r[i] * 255);
    out[i * 4 + 1] = Math.round((g ?? r)[i] * 255);
    out[i * 4 + 2] = Math.round((b ?? r)[i] * 255);
    out[i * 4 + 3] = a ? Math.round(a[i] * 255) : 255;
  }
  return out;
}
