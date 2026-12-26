/**
 * Graphics quality tiers. Pure logic (no WebGL) so it can be unit-tested.
 *
 * - high:   PBR materials, 2048 soft shadows, bloom, colour grading, MSAA (low-DPI screens)
 * - medium: PBR materials, 1024 soft shadows, bloom at lower resolution, colour grading
 * - low:    simple lit materials, blob shadows, no post-processing (old / slow phones)
 *
 * `auto` picks a tier from what the device reports, and the game can still step down
 * at run time if frames are slow (see Renderer.adapt).
 */
export type QualitySetting = 'auto' | 'high' | 'medium' | 'low';
export type QualityTier = 'high' | 'medium' | 'low';

export interface TierSpec {
  pbr: boolean;
  shadows: boolean;
  shadowMapSize: number;
  post: boolean;
  bloom: boolean;
  /** Bloom buffer scale relative to the screen. */
  bloomScale: number;
  /** MSAA samples for the scene buffer (0 = none). */
  msaa: number;
  /** Fine surface detail: brick normal maps, plaster grime, wet paving. */
  detail: boolean;
  /** Upper bound on the device pixel ratio. */
  maxPixelRatio: number;
}

export const TIERS: Record<QualityTier, TierSpec> = {
  high: { pbr: true, shadows: true, shadowMapSize: 2048, post: true, bloom: true, bloomScale: 0.5, msaa: 4, detail: true, maxPixelRatio: 2 },
  medium: { pbr: true, shadows: true, shadowMapSize: 1024, post: true, bloom: true, bloomScale: 0.35, msaa: 0, detail: true, maxPixelRatio: 1.5 },
  low: { pbr: false, shadows: false, shadowMapSize: 0, post: false, bloom: false, bloomScale: 0, msaa: 0, detail: false, maxPixelRatio: 1.25 },
};

export interface DeviceInfo {
  /** navigator.hardwareConcurrency (0 if unknown). */
  cores: number;
  /** navigator.deviceMemory in GB (0 if unknown; Safari never reports it). */
  memory: number;
  /** Touch-first device (phone or tablet). */
  mobile: boolean;
  /** WebGL2 available (needed for MSAA render targets and half-float buffers). */
  webgl2: boolean;
  /** Unmasked GPU renderer string, lower-cased ('' if hidden). */
  gpu: string;
}

const WEAK_GPU = /(mali-4|mali-t[6-7]|adreno \(tm\) [2-4]\d\d|adreno [2-4]\d\d|powervr sgx|powervr rogue g6|intel\(r\) hd graphics [2-4]\d{3}|swiftshader|llvmpipe|software)/;

/** Choose a tier for `auto` from what the device tells us. */
export function detectTier(d: DeviceInfo): QualityTier {
  if (!d.webgl2 || WEAK_GPU.test(d.gpu)) return 'low';
  if ((d.memory > 0 && d.memory <= 2) || (d.cores > 0 && d.cores <= 2)) return 'low';
  if (d.mobile) {
    // Recent phones and tablets handle the medium tier comfortably.
    if ((d.memory === 0 || d.memory >= 4) && (d.cores === 0 || d.cores >= 6)) return 'medium';
    return 'low';
  }
  if (d.memory > 0 && d.memory < 4) return 'medium';
  return 'high';
}

export function resolveTier(setting: QualitySetting, d: DeviceInfo): QualityTier {
  return setting === 'auto' ? detectTier(d) : setting;
}

/** The tier one step cheaper (used when a device keeps dropping frames). */
export function lowerTier(t: QualityTier): QualityTier {
  return t === 'high' ? 'medium' : 'low';
}

export function isQualitySetting(v: unknown): v is QualitySetting {
  return v === 'auto' || v === 'high' || v === 'medium' || v === 'low';
}

/** Read the device. Browser-only. */
export function readDevice(): DeviceInfo {
  const nav = navigator as Navigator & { deviceMemory?: number };
  let gpu = '';
  let webgl2 = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    webgl2 = !!gl;
    const g = (gl ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    const ext = g?.getExtension('WEBGL_debug_renderer_info');
    if (g && ext) gpu = String(g.getParameter(ext.UNMASKED_RENDERER_WEBGL)).toLowerCase();
    (g?.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
  } catch {
    /* ignore */
  }
  return {
    cores: nav.hardwareConcurrency || 0,
    memory: nav.deviceMemory || 0,
    mobile: matchMedia('(pointer: coarse)').matches,
    webgl2,
    gpu,
  };
}

/** The tier the game booted with (materials are created for it). */
let current: QualityTier = 'high';
export function setActiveTier(t: QualityTier): void {
  current = t;
}
export function activeTier(): QualityTier {
  return current;
}
export function activeSpec(): TierSpec {
  return TIERS[current];
}
