import { describe, expect, it } from 'vitest';
import { detectTier, isQualitySetting, lowerTier, resolveTier, TIERS, type DeviceInfo } from '../src/render/Quality';
import { brickField, fbm, heightToNormal, packChannels, valueNoise } from '../src/render/ProceduralMaps';
import { defaultProfile, migrate } from '../src/profile/Profile';

const desktop: DeviceInfo = { cores: 8, memory: 8, mobile: false, webgl2: true, gpu: 'angle (nvidia geforce rtx 3060)' };
const phone: DeviceInfo = { cores: 8, memory: 0, mobile: true, webgl2: true, gpu: 'apple gpu' };

describe('quality tiers', () => {
  it('picks high on a capable desktop and medium on a modern phone', () => {
    expect(detectTier(desktop)).toBe('high');
    expect(detectTier(phone)).toBe('medium');
  });

  it('falls back to low without WebGL2, on weak or software GPUs, or little memory', () => {
    expect(detectTier({ ...desktop, webgl2: false })).toBe('low');
    expect(detectTier({ ...desktop, gpu: 'google swiftshader' })).toBe('low');
    expect(detectTier({ ...phone, gpu: 'mali-400 mp' })).toBe('low');
    expect(detectTier({ ...phone, memory: 2 })).toBe('low');
    expect(detectTier({ ...phone, cores: 4, memory: 3 })).toBe('low');
    expect(detectTier({ ...desktop, memory: 3 })).toBe('medium');
  });

  it('respects a manual choice and steps down', () => {
    expect(resolveTier('low', desktop)).toBe('low');
    expect(resolveTier('high', phone)).toBe('high');
    expect(resolveTier('auto', phone)).toBe('medium');
    expect(lowerTier('high')).toBe('medium');
    expect(lowerTier('medium')).toBe('low');
    expect(lowerTier('low')).toBe('low');
  });

  it('gets cheaper with every tier', () => {
    expect(TIERS.high.shadowMapSize).toBeGreaterThan(TIERS.medium.shadowMapSize);
    expect(TIERS.medium.bloomScale).toBeLessThan(TIERS.high.bloomScale);
    expect(TIERS.low.post || TIERS.low.shadows || TIERS.low.pbr).toBe(false);
  });

  it('validates stored settings', () => {
    expect(isQualitySetting('auto')).toBe(true);
    expect(isQualitySetting('ultra')).toBe(false);
    expect(defaultProfile().settings.quality).toBe('auto');
    expect(migrate({ version: 1, settings: { quality: 'low' } }).settings.quality).toBe('low');
    expect(migrate({ version: 1, settings: { quality: 'potato' } }).settings.quality).toBe('auto');
    expect(migrate({ version: 1, settings: { music: 0.5 } }).settings.quality).toBe('auto');
  });
});

describe('procedural maps', () => {
  const S = 64;

  it('value noise stays in 0..1, is deterministic and tiles seamlessly', () => {
    const a = valueNoise(S, 8, 3);
    const b = valueNoise(S, 8, 3);
    expect(Array.from(a)).toEqual(Array.from(b));
    let maxStep = 0;
    let maxWrap = 0;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S - 1; x++) maxStep = Math.max(maxStep, Math.abs(a[y * S + x + 1] - a[y * S + x]));
      maxWrap = Math.max(maxWrap, Math.abs(a[y * S] - a[y * S + S - 1]));
      for (let x = 0; x < S; x++) {
        expect(a[y * S + x]).toBeGreaterThanOrEqual(0);
        expect(a[y * S + x]).toBeLessThanOrEqual(1);
      }
    }
    // Crossing the edge is no bigger a jump than stepping between neighbours inside.
    expect(maxWrap).toBeLessThanOrEqual(maxStep + 1e-6);
  });

  it('fBm is normalised to the full 0..1 range', () => {
    const f = fbm(S, 4, 3, 9);
    expect(Math.min(...f)).toBeCloseTo(0, 5);
    expect(Math.max(...f)).toBeCloseTo(1, 5);
  });

  it('a flat height field gives straight-up normals', () => {
    const n = heightToNormal(new Float32Array(S * S).fill(0.5), S, 4);
    expect([n[0], n[1], n[2], n[3]]).toEqual([128, 128, 255, 255]);
  });

  it('bricks have raised faces, sunken mortar and lit edges', () => {
    const { height, tint } = brickField(S, 8, 4, 1);
    const hs = Array.from(height);
    expect(Math.min(...hs)).toBe(0);
    expect(Math.max(...hs)).toBeGreaterThan(0.8);
    // Some mortar, mostly brick.
    const mortar = hs.filter((h) => h < 0.1).length / hs.length;
    expect(mortar).toBeGreaterThan(0.05);
    expect(mortar).toBeLessThan(0.5);
    for (const t of tint) expect(Math.abs(t)).toBeLessThanOrEqual(1);
    const n = heightToNormal(height, S, 6);
    let tilted = 0;
    for (let i = 0; i < S * S; i++) if (Math.abs(n[i * 4] - 128) > 20 || Math.abs(n[i * 4 + 1] - 128) > 20) tilted++;
    expect(tilted).toBeGreaterThan(0);
  });

  it('packs channels into RGBA bytes', () => {
    const r = new Float32Array([0, 1]);
    const g = new Float32Array([0.5, 0.5]);
    expect(Array.from(packChannels(1, r.subarray(0, 1), g.subarray(0, 1)))).toEqual([0, 128, 0, 255]);
  });
});
