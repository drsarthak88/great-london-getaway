import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { TierSpec } from './Quality';

/** Colour grade settings (applied after tone mapping). Tuned for a bright, sunny storybook. */
export interface GradeSettings {
  exposure: number;
  /** 0 = Khronos PBR Neutral (keeps bright colours true), 1 = ACES filmic (more contrast). */
  filmic: number;
  contrast: number;
  saturation: number;
  /** Extra saturation for colours that are still muted (skin, plaster), not the loud ones. */
  vibrance: number;
  /** Warm the highlights / cool the shadows a touch. */
  warmth: number;
  vignette: number;
}

export const DEFAULT_GRADE: GradeSettings = {
  exposure: 1.0,
  filmic: 0.35,
  contrast: 1.1,
  saturation: 1.14,
  vibrance: 0.25,
  warmth: 0.06,
  vignette: 0.22,
};

/**
 * One full-screen pass doing all the "camera" work at once (cheaper than a pass each):
 * exposure, filmic tone mapping (so bright skies and glowing lamps roll off instead of
 * burning out), colour grading, a soft vignette and the final sRGB encode.
 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1 },
    uFilmic: { value: 0 },
    uContrast: { value: 1 },
    uSaturation: { value: 1 },
    uVibrance: { value: 0 },
    uWarmth: { value: 0 },
    uVignette: { value: 0 },
    uAspect: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure, uFilmic, uContrast, uSaturation, uVibrance, uWarmth, uVignette, uAspect;
    varying vec2 vUv;

    // ACES filmic (Stephen Hill's fit, as in three.js).
    vec3 RRTAndODTFit(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    vec3 acesFilmic(vec3 color) {
      const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color = ACESInputMat * color;
      color = RRTAndODTFit(color);
      color = ACESOutputMat * color;
      return clamp(color, 0.0, 1.0);
    }
    // Khronos PBR Neutral: leaves colours below the shoulder untouched.
    vec3 neutral(vec3 color) {
      const float startCompression = 0.8 - 0.04;
      const float desaturation = 0.15;
      float x = min(color.r, min(color.g, color.b));
      float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= offset;
      float peak = max(color.r, max(color.g, color.b));
      if (peak < startCompression) return color;
      float d = 1.0 - startCompression;
      float newPeak = 1.0 - d * d / (peak + d - startCompression);
      color *= newPeak / peak;
      float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
      return mix(color, vec3(newPeak), g);
    }
    vec3 toSRGB(vec3 c) {
      c = clamp(c, 0.0, 1.0);
      return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    }

    void main() {
      vec3 hdr = max(texture2D(tDiffuse, vUv).rgb, 0.0) * uExposure;
      vec3 c = mix(neutral(hdr), acesFilmic(hdr * 1.25), uFilmic);

      // Saturation and vibrance (in linear light).
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
      c = mix(vec3(l), c, uSaturation + uVibrance * (1.0 - sat));

      // Warm highlights, slightly cool shadows.
      c *= mix(vec3(1.0 - uWarmth * 0.5, 1.0, 1.0 + uWarmth), vec3(1.0 + uWarmth, 1.0 + uWarmth * 0.3, 1.0 - uWarmth), smoothstep(0.05, 0.6, l));

      vec3 s = toSRGB(c);
      s = (s - 0.5) * uContrast + 0.5;

      // Soft vignette, round on any screen shape.
      vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
      s *= 1.0 - uVignette * smoothstep(0.35, 1.05, length(p) * 1.25);

      gl_FragColor = vec4(clamp(s, 0.0, 1.0), 1.0);
    }`,
};

/** Bloom whose buffers can be smaller than UnrealBloomPass's default (half resolution). */
class ScaledBloomPass extends UnrealBloomPass {
  scale = 0.5;
  override setSize(width: number, height: number): void {
    // UnrealBloomPass halves what it is given.
    super.setSize(Math.max(2, Math.round(width * this.scale * 2)), Math.max(2, Math.round(height * this.scale * 2)));
  }
}

export class PostFX {
  readonly composer: EffectComposer;
  readonly bloom: ScaledBloomPass;
  readonly grade: ShaderPass;
  readonly settings: GradeSettings = { ...DEFAULT_GRADE };

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, spec: TierSpec) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: spec.msaa });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new ScaledBloomPass(new THREE.Vector2(size.x, size.y), 0.45, 0.5, 1.15);
    this.bloom.scale = spec.bloomScale;
    this.bloom.enabled = spec.bloom;
    this.composer.addPass(this.bloom);
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    this.applySettings();
  }

  applySettings(): void {
    const u = this.grade.uniforms;
    const s = this.settings;
    u.uExposure.value = s.exposure;
    u.uFilmic.value = s.filmic;
    u.uContrast.value = s.contrast;
    u.uSaturation.value = s.saturation;
    u.uVibrance.value = s.vibrance;
    u.uWarmth.value = s.warmth;
    u.uVignette.value = s.vignette;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.grade.uniforms.uAspect.value = width / Math.max(1, height);
  }

  render(dt: number): void {
    this.composer.render(dt);
  }
}
