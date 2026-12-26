import * as THREE from 'three';
import { SUN_DIRECTION } from './Atmosphere';

/**
 * A procedural environment map for image-based lighting: a sunny sky gradient, a warm
 * street-coloured ground, a bright sun and a band of pale "buildings" at the horizon,
 * pre-filtered with PMREM. Glossy paint, glass and gold pick up believable reflections,
 * and rough surfaces get a soft sky fill, without loading any image files.
 */
export function buildEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const sunDir = SUN_DIRECTION.clone();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(10, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uSun: { value: sunDir } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun;
        varying vec3 vDir;
        void main() {
          float h = vDir.y;
          vec3 zenith = vec3(0.5, 0.7, 1.0);
          vec3 horizon = vec3(1.0, 0.93, 0.8);
          vec3 ground = vec3(0.42, 0.36, 0.30);
          vec3 c = mix(horizon, zenith, smoothstep(0.0, 0.6, h));
          // Pale facades around the horizon, so shiny things reflect a street, not a void.
          float band = smoothstep(-0.02, 0.0, h) * (1.0 - smoothstep(0.12, 0.2, h));
          c = mix(c, vec3(0.95, 0.72, 0.55), band * 0.55);
          c = mix(c, ground, smoothstep(0.0, -0.08, h));
          float s = max(dot(vDir, uSun), 0.0);
          c += vec3(1.0, 0.9, 0.7) * (pow(s, 600.0) * 40.0 + pow(s, 12.0) * 0.6);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  scene.add(sky);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.02, 0.1, 100);
  pmrem.dispose();
  sky.geometry.dispose();
  (sky.material as THREE.Material).dispose();
  return rt.texture;
}
