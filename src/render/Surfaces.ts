import * as THREE from 'three';
import { brickField, fbm, heightToNormal, packChannels } from './ProceduralMaps';
import { GLOBAL_UNIFORMS, patchMaterial } from './Materials';
import { activeSpec } from './Quality';

/**
 * Procedural surface detail for the city, generated at start-up (no image downloads):
 *
 * - Facades: brick courses with a normal map so every brick has a lit edge, white stucco
 *   ground floors on brick terraces, and noise-driven ageing on plaster (rain streaks,
 *   blotches, rising damp) plus a dark band where walls meet the pavement (fake ambient
 *   occlusion).
 * - Street: asphalt grain and patched tarmac, worn markings, paving slabs with dark
 *   grooves, and a roughness map that leaves some paving wet and shiny and the rest dry
 *   (more of it wet in the rain), plus warm pools of lamplight in fog.
 * - River: an animated normal map; the PBR Fresnel term makes it reflect the sky at a
 *   glancing angle.
 *
 * Texture coordinates come from track-space positions in the shader, so stretched
 * instanced boxes never smear their bricks, and the street scrolls without seams.
 */

const SIZE = 256;
let noiseTex: THREE.DataTexture | null = null;
let brickTex: THREE.DataTexture | null = null;
let waterNormal: THREE.DataTexture | null = null;

function dataTexture(data: Uint8Array): THREE.DataTexture {
  const t = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** RGBA noise: R large blotches, G medium, B fine grain, A medium (other seed). */
export function getNoiseTexture(): THREE.DataTexture {
  if (!noiseTex) noiseTex = dataTexture(packChannels(SIZE, fbm(SIZE, 4, 4, 11), fbm(SIZE, 16, 3, 23), fbm(SIZE, 64, 2, 37), fbm(SIZE, 8, 4, 51)));
  return noiseTex;
}

/** RGB brick normal map; A = 0 on mortar, else 0.35..1 brick-to-brick tint. One tile = 1 m. */
export function getBrickTexture(): THREE.DataTexture {
  if (!brickTex) {
    const { height, tint } = brickField(SIZE, 8, 4, 5);
    const data = heightToNormal(height, SIZE, 6);
    for (let i = 0; i < SIZE * SIZE; i++) {
      const brick = height[i] > 0.5 ? 1 : 0;
      data[i * 4 + 3] = brick ? Math.round((0.35 + 0.65 * (tint[i] * 0.5 + 0.5)) * 255) : 0;
    }
    brickTex = dataTexture(data);
  }
  return brickTex;
}

/** Gentle ripples for the river. */
export function getWaterNormal(): THREE.DataTexture {
  if (!waterNormal) waterNormal = dataTexture(heightToNormal(fbm(SIZE, 8, 3, 77), SIZE, 3));
  return waterNormal;
}

/** Uniforms the street shaders read every frame (set by the game). */
export const SURFACE_UNIFORMS = {
  /** Track distance the world has scrolled (World.root.position.z). */
  uScroll: { value: 0 },
  /** 0 dry .. 1 pouring: how much of the paving is wet. */
  uWet: { value: 0 },
  /** Strength of the pools of lamplight on the street (fog, dusk). */
  uLampGlow: { value: 0 },
};

const HASH = /* glsl */ `
  float glgHash(vec2 p) { p = mod(p, 251.0); return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;

/** Brick, stucco and aged plaster for the instanced terrace blocks (and chimneys). */
export function patchFacade(mat: THREE.Material): void {
  if (!activeSpec().detail) return;
  const noise = getNoiseTexture();
  const brick = getBrickTexture();
  patchMaterial(mat, 'facade', (s) => {
    s.uniforms.uNoise = { value: noise };
    s.uniforms.uBrick = { value: brick };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTrack;\nvarying vec3 vFacN;\nvarying vec3 vInst;\nvarying float vHouse;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vTrack = (instanceMatrix * vec4(transformed, 1.0)).xyz;
          vFacN = mat3(instanceMatrix) * objectNormal;
          vInst = instanceMatrix[3].xyz;
        #else
          vTrack = transformed; vFacN = objectNormal; vInst = vec3(0.0);
        #endif
          // One random value per house, worked out per vertex (identical for every vertex
          // of an instance, so it never flickers) from small, wrapped numbers.
          vec2 cellId = mod(floor(vInst.xz * vec2(0.37, 0.37)), 251.0);
          vHouse = fract(sin(cellId.x * 12.9898 + cellId.y * 78.233) * 43758.5453);`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uNoise;
        uniform sampler2D uBrick;
        varying vec3 vTrack;
        varying vec3 vFacN;
        varying vec3 vInst;
        varying float vHouse;
        vec2 facUv; vec3 facT; vec3 facB; vec3 facN; float facBrick; float facRoof; float facGrime; float facDetail;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          facN = normalize(vFacN);
          vec3 an = abs(facN);
          facB = vec3(0.0, 1.0, 0.0);
          facRoof = step(0.7, an.y);
          if (an.y > 0.7) { facUv = vec2(vTrack.x, -vTrack.z); facT = vec3(1.0, 0.0, 0.0); facB = vec3(0.0, 0.0, -1.0); }
          else if (an.x > an.z) { facUv = vec2(-vTrack.z * sign(facN.x), vTrack.y); facT = vec3(0.0, 0.0, -sign(facN.x)); }
          else { facUv = vec2(vTrack.x * sign(facN.z), vTrack.y); facT = vec3(sign(facN.z), 0.0, 0.0); }
          float h = vTrack.y - vInst.y;
          // Half the terraces are brick above a white stucco ground floor; the rest plaster.
          float brickHouse = step(0.5, vHouse) * (1.0 - facRoof);
          facBrick = brickHouse * step(2.75, h);
          vec4 bk = texture2D(uBrick, facUv * vec2(0.9, 1.0));
          // Fade brick detail as it gets too small on screen (no shimmering at a distance
          // or at glancing angles).
          float fw = max(length(dFdx(facUv)), length(dFdy(facUv)));
          facDetail = 1.0 - smoothstep(0.012, 0.045, fw);
          float mortar = (1.0 - smoothstep(0.02, 0.2, bk.a)) * facDetail;
          float tint = (bk.a - 0.35) / 0.65 * 2.0 - 1.0;
          vec3 col = diffuseColor.rgb;
          vec3 brickCol = col * (0.9 + 0.12 * tint * (1.0 - mortar));
          brickCol = mix(brickCol, mix(col, vec3(0.9, 0.87, 0.8), 0.5), mortar * 0.75);
          col = mix(col, brickCol, facBrick);
          // Stucco ground floor with a crisp cream band.
          float stucco = brickHouse * (1.0 - step(2.75, h));
          col = mix(col, mix(col, vec3(1.0, 0.95, 0.86), 0.55), stucco);
          // Ageing: blotches, rain streaks running down from the roofline, rising damp.
          float blot = smoothstep(0.55, 0.95, texture2D(uNoise, facUv * 0.11).r);
          float streak = smoothstep(0.55, 0.95, texture2D(uNoise, vec2(facUv.x * 0.45, facUv.y * 0.035)).g);
          float damp = 1.0 - smoothstep(0.3, 1.5, h);
          facGrime = (blot * 0.12 + streak * 0.1) * (1.0 - facBrick * 0.5) + damp * 0.1;
          col *= 1.0 - facGrime;
          // Ambient occlusion where the wall meets the pavement.
          col *= mix(0.68, 1.0, smoothstep(0.0, 1.2, h));
          // Roofs: weathered.
          col = mix(col, col * vec3(0.78, 0.76, 0.8), facRoof);
          diffuseColor.rgb = col;
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 tn = texture2D(uBrick, facUv * vec2(0.9, 1.0)).xyz * 2.0 - 1.0;
          tn.xy *= facBrick * facDetail;
          // Faint plaster texture everywhere.
          tn.xy += (texture2D(uNoise, facUv * 0.22).rg - 0.5) * 0.16 * facDetail;
          vec3 nW = normalize(facT * tn.x + facB * tn.y + facN * max(tn.z, 0.2));
          normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(mix(0.72, 0.9, facBrick) + facGrime * 0.6, 0.0, 1.0);`,
      );
  });
}

/** Asphalt, worn paint, paving slabs, wet patches and lamplight for the street base. */
export function patchGround(mat: THREE.Material, roadHalf: number, streetEdge: number, lampX: number, lampPeriod: number, lampOffset: number): void {
  if (!activeSpec().detail) return;
  const noise = getNoiseTexture();
  const f = (n: number) => n.toFixed(4);
  patchMaterial(mat, 'ground', (s) => {
    s.uniforms.uNoise = { value: noise };
    s.uniforms.uScroll = SURFACE_UNIFORMS.uScroll;
    s.uniforms.uWet = SURFACE_UNIFORMS.uWet;
    s.uniforms.uLampGlow = SURFACE_UNIFORMS.uLampGlow;
    s.uniforms.uTime = GLOBAL_UNIFORMS.uTime;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float kind;\nvarying float vKind;\nvarying vec3 vTrack;\nuniform float uScroll;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKind = kind;\nvTrack = (modelMatrix * vec4(transformed, 1.0)).xyz - vec3(0.0, 0.0, uScroll);');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uNoise;
        uniform float uWet;
        uniform float uLampGlow;
        varying float vKind;
        varying vec3 vTrack;
        ${HASH}
        float gWet; float gRough; float gPool;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 p = vTrack.xz;
          vec4 nA = texture2D(uNoise, p * 0.045);
          vec4 nB = texture2D(uNoise, p * 0.35);
          vec4 nC = texture2D(uNoise, p * 1.7);
          vec3 col = diffuseColor.rgb;
          float ax = abs(vTrack.x);
          gRough = 0.85;
          // Puddle mask: a few damp patches in the sun, half the street in the rain.
          float puddle = texture2D(uNoise, p * 0.06 + vec2(0.37, 0.11)).a;
          float wetLine = mix(0.8, 0.52, uWet);
          gWet = smoothstep(wetLine, wetLine + 0.05, puddle);
          if (vKind < 0.5) {
            // Asphalt: grain, patched repairs, darker gutters by the kerb.
            col *= 0.9 + 0.16 * nB.g + 0.1 * (nC.b - 0.5);
            col *= mix(1.0, 0.86, smoothstep(0.62, 0.66, nA.r));
            col *= mix(0.78, 1.0, smoothstep(0.0, 0.55, ${f(roadHalf)} - ax));
            gRough = 0.78 + 0.15 * nC.b;
          } else if (vKind < 1.5) {
            // Road paint, worn by tyres.
            col *= 0.86 + 0.14 * nC.b;
            col = mix(col, col * 0.75, smoothstep(0.6, 0.85, nB.a) * 0.5);
            gRough = 0.6;
            gWet *= 0.5;
          } else if (vKind < 2.5) {
            // Paving slabs with grooves (dark: ambient occlusion in the joints).
            vec2 uv = vec2(vTrack.x * 0.9, vTrack.z * 0.8);
            vec2 cell = floor(uv);
            vec2 fr = fract(uv);
            float e = min(min(fr.x, 1.0 - fr.x), min(fr.y, 1.0 - fr.y));
            float gfw = max(length(dFdx(uv)), length(dFdy(uv)));
            float groove = (1.0 - smoothstep(0.012, 0.05, e)) * (1.0 - smoothstep(0.03, 0.12, gfw));
            col *= 0.92 + 0.13 * glgHash(cell) + 0.06 * (nC.b - 0.5);
            col *= 1.0 - 0.35 * groove;
            // Shade against the house fronts.
            col *= mix(0.72, 1.0, smoothstep(0.0, 0.9, ${f(streetEdge)} - ax));
            gRough = 0.8 + 0.12 * nB.g;
          } else {
            // Grass / ground beyond the pavement.
            col *= 0.8 + 0.35 * nA.r + 0.1 * (nB.g - 0.5);
            gRough = 0.95;
            gWet = 0.0;
          }
          // Wet: darker and glossy.
          col *= mix(1.0, 0.8, gWet);
          gRough = mix(gRough, 0.06, gWet);
          // Pools of lamplight under the street lamps.
          float lz = mod(-vTrack.z - ${f(lampOffset)} + ${f(lampPeriod / 2)}, ${f(lampPeriod)}) - ${f(lampPeriod / 2)};
          float dx = ax - ${f(lampX)};
          gPool = exp(-(dx * dx * 0.55 + lz * lz * 0.2)) * uLampGlow;
          diffuseColor.rgb = col;
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = gRough;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.72, 0.35) * gPool * (0.6 + 0.4 * gWet);`,
      );
  });
}
