import * as THREE from 'three';
import { GLOBAL_UNIFORMS } from './Materials';
import { SURFACE_UNIFORMS } from './Surfaces';

const COUNT = 260;
const SPAN_Z = 72;

/**
 * Floating motes in the air: sunlit dust and pollen, drifting fluff in the parks, thick
 * specks in a fog. All the motion happens in the vertex shader (wind sway, slow fall,
 * scrolling with the street), so it costs one draw call and no CPU time per frame.
 */
export class AmbientParticles {
  readonly points: THREE.Points;
  private readonly uniforms = {
    uTime: GLOBAL_UNIFORMS.uTime,
    uScroll: SURFACE_UNIFORMS.uScroll,
    uColor: { value: new THREE.Color(1.6, 1.35, 0.9) },
    uAmount: { value: 0.6 },
    uSize: { value: 1 },
    uPixel: { value: 1 },
  };

  constructor(scene: THREE.Scene) {
    const pos = new Float32Array(COUNT * 3);
    const seed = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      pos[i * 3] = (Math.random() * 2 - 1) * 15;
      pos[i * 3 + 1] = 0.4 + Math.random() * 9;
      pos[i * 3 + 2] = Math.random() * SPAN_Z;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime, uScroll, uAmount, uSize, uPixel;
        attribute float seed;
        varying float vFade;
        void main() {
          vec3 p = position;
          float t = uTime * (0.6 + seed * 0.5);
          p.x += sin(t * 0.7 + seed * 40.0) * 0.6;
          p.y += sin(t * 0.9 + seed * 17.0) * 0.35 - mod(uTime * 0.12 * seed, 2.0);
          // Stream toward the camera with the street, wrapping round.
          p.z = mod(p.z + uScroll, ${SPAN_Z.toFixed(1)}) - ${(SPAN_Z - 10).toFixed(1)};
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          // Only some motes show at low amounts; fade at the ends of the box and when close.
          float on = step(seed, uAmount);
          float edge = smoothstep(0.0, 6.0, p.z + ${(SPAN_Z - 10).toFixed(1)}) * smoothstep(10.0, 4.0, p.z);
          vFade = on * edge * smoothstep(1.0, 4.0, -mv.z);
          gl_PointSize = uSize * uPixel * (0.05 + seed * 0.05) * 300.0 / max(1.0, -mv.z);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vFade;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(d));
          if (vFade * a < 0.01) discard;
          gl_FragColor = vec4(uColor * a * vFade * 0.6, 1.0);
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  /** Mood for the place: colour (HDR, >1 glows), share of motes shown and size. */
  set(color: THREE.Color, amount: number, size = 1): void {
    this.uniforms.uColor.value.copy(color);
    this.uniforms.uAmount.value = amount;
    this.uniforms.uSize.value = size;
  }

  setPixelRatio(ratio: number): void {
    this.uniforms.uPixel.value = ratio;
  }
}
