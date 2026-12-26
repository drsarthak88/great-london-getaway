import * as THREE from 'three';
import { activeSpec } from './Quality';

/**
 * Material factories. On the high and medium tiers every lit surface is physically based
 * (MeshStandardMaterial: base colour, roughness, metalness, emissive, lit by the sun, a
 * sky fill and a procedural environment map). The low tier swaps in MeshLambertMaterial,
 * which is much cheaper on old phones but takes the same options.
 *
 * Materials are cached by their options, so identical props share one material (fewer
 * shader programs, fewer state changes). Do not mutate a returned material unless you
 * created it with `unique: true`.
 */
export type LitMaterial = THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;

export interface SurfaceOptions {
  emissive?: number;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  /** 0 = mirror-smooth, 1 = chalky. Default 0.62 (painted wood, plaster). */
  roughness?: number;
  /** 0 = paint / plastic / stone, 1 = bare metal (gold, brass, chrome). */
  metalness?: number;
  /** Fresnel rim light: a thin bright line round the silhouette (characters). */
  rim?: boolean;
  /** Return a material of its own (safe to animate). */
  unique?: boolean;
}

/** Shared uniforms for the shader patches (time for animated surfaces, rim colour). */
export const GLOBAL_UNIFORMS = {
  uTime: { value: 0 },
  uRimColor: { value: new THREE.Color(1.0, 0.93, 0.78) },
  uRimStrength: { value: 0.55 },
};

const DEFAULT_ROUGHNESS = 0.62;

const cache = new Map<string, LitMaterial>();

function make(params: THREE.MeshStandardMaterialParameters, opts: SurfaceOptions): LitMaterial {
  const pbrOn = activeSpec().pbr;
  let mat: LitMaterial;
  if (pbrOn) {
    mat = new THREE.MeshStandardMaterial({
      ...params,
      roughness: opts.roughness ?? DEFAULT_ROUGHNESS,
      metalness: opts.metalness ?? 0,
    });
  } else {
    const { roughness: _r, metalness: _m, ...rest } = params;
    mat = new THREE.MeshLambertMaterial(rest as THREE.MeshLambertMaterialParameters);
  }
  if (opts.rim) addRim(mat);
  return mat;
}

/** A shared lit material for a colour. */
export function pbr(color: number, opts: SurfaceOptions = {}): LitMaterial {
  const key = `c${color}|${opts.emissive ?? 0}|${opts.emissiveIntensity ?? 1}|${opts.opacity ?? 1}|${opts.roughness ?? '-'}|${opts.metalness ?? 0}|${opts.rim ? 1 : 0}`;
  let mat = opts.unique ? undefined : cache.get(key);
  if (!mat) {
    mat = make(
      {
        color,
        emissive: opts.emissive ?? 0x000000,
        emissiveIntensity: opts.emissiveIntensity ?? 1,
        transparent: opts.transparent ?? (opts.opacity !== undefined && opts.opacity < 1),
        opacity: opts.opacity ?? 1,
      },
      opts,
    );
    // Plain single-colour parts can be merged into vertex-coloured meshes (see Merge.ts).
    mat.userData.plain = !mat.transparent;
    mat.userData.surf = surfOf(opts);
    if (!opts.unique) cache.set(key, mat);
  }
  return mat;
}

/** A shared lit material with a colour map (stripes, checks, signs). */
export function pbrMap(map: THREE.Texture, opts: SurfaceOptions & { color?: number } = {}): LitMaterial {
  const key = `m${map.uuid}|${opts.color ?? 0xffffff}|${opts.emissive ?? 0}|${opts.emissiveIntensity ?? 1}|${opts.roughness ?? '-'}|${opts.metalness ?? 0}|${opts.transparent ? 1 : 0}`;
  let mat = opts.unique ? undefined : cache.get(key);
  if (!mat) {
    mat = make(
      {
        color: opts.color ?? 0xffffff,
        map,
        emissive: opts.emissive ?? 0x000000,
        emissiveIntensity: opts.emissiveIntensity ?? 1,
        transparent: opts.transparent ?? false,
        // Emissive signs glow with their own picture, not a flat colour.
        emissiveMap: opts.emissive !== undefined ? map : null,
      },
      opts,
    );
    if (!opts.unique) cache.set(key, mat);
  }
  return mat;
}

/** Per-vertex surface parameters for merged meshes: (gloss, metalness, emissive). */
export function surfOf(opts: SurfaceOptions): [number, number, number] {
  let glow = 0;
  if (opts.emissive && (opts.emissiveIntensity ?? 1) > 0) {
    const e = new THREE.Color(opts.emissive);
    glow = (opts.emissiveIntensity ?? 1) * Math.max(e.r, e.g, e.b);
  }
  return [1 - (opts.roughness ?? DEFAULT_ROUGHNESS), opts.metalness ?? 0, glow];
}

const vcCache = new Map<string, LitMaterial>();

/**
 * Shared material for merged meshes: colour comes from per-vertex colours and the
 * surface (gloss, metalness, glow) from a per-vertex `surf` attribute, so a whole
 * double-decker - glossy paint, chrome, glass and glowing lamps - is still one draw call.
 * Geometry without `surf` reads as matte, non-metal, not glowing.
 */
export function pbrVertexColors(opts: { rim?: boolean } = {}): LitMaterial {
  const key = opts.rim ? 'rim' : 'plain';
  let mat = vcCache.get(key);
  if (!mat) {
    mat = make({ color: 0xffffff, vertexColors: true }, { rim: false });
    addSurfAttribute(mat);
    if (opts.rim) addRim(mat);
    vcCache.set(key, mat);
  }
  return mat;
}

// ---------- shader patches ----------

type Patch = (shader: THREE.WebGLProgramParametersWithUniforms) => void;

/** Chain an onBeforeCompile patch onto a material (several patches can stack). */
export function patchMaterial(mat: THREE.Material, id: string, patch: Patch): void {
  const prev = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  const had = (mat.userData.patches as string[] | undefined) ?? [];
  mat.userData.patches = [...had, id];
  mat.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    patch(shader);
  };
  mat.customProgramCacheKey = () => prevKey() + '|' + id;
  mat.needsUpdate = true;
}

function addSurfAttribute(mat: LitMaterial): void {
  const isStd = (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial;
  patchMaterial(mat, 'surf', (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 surf;\nvarying vec3 vSurf;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = surf;');
    let f = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSurf;');
    if (isStd) {
      f = f
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(1.0 - vSurf.x, 0.04, 1.0);')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.y;');
    }
    f = f.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vSurf.z;');
    s.fragmentShader = f;
  });
}

/** Fresnel rim light: brightest where the surface turns away from the camera. */
export function addRim(mat: THREE.Material): void {
  patchMaterial(mat, 'rim', (s) => {
    s.uniforms.uRimColor = GLOBAL_UNIFORMS.uRimColor;
    s.uniforms.uRimStrength = GLOBAL_UNIFORMS.uRimStrength;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float ndv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
          float rim = smoothstep(0.62, 1.0, 1.0 - ndv);
          // Mostly from above, like sky light catching the edge.
          float up = 0.55 + 0.45 * clamp(normal.y * 0.5 + 0.5, 0.0, 1.0);
          totalEmissiveRadiance += uRimColor * rim * up * uRimStrength;
        }`,
      );
  });
}

/** Surface presets. */
export const GLOSS_PAINT: SurfaceOptions = { roughness: 0.3 };
export const GLASS: SurfaceOptions = { roughness: 0.06 };
export const CHROME: SurfaceOptions = { metalness: 1, roughness: 0.16 };
export const GOLD: SurfaceOptions = { metalness: 1, roughness: 0.26 };
export const BRASS: SurfaceOptions = { metalness: 1, roughness: 0.34 };
export const FABRIC: SurfaceOptions = { roughness: 0.9 };
