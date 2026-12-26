import * as THREE from 'three';
import { CONFIG } from '../config';
import { setOutlinePixelSize } from './Outline';
import { activeSpec, activeTier, type QualityTier } from './Quality';
import { PostFX } from './PostFX';
import { installAtmosphere, SUN_DIRECTION } from './Atmosphere';
import { buildEnvironment } from './Environment';

/**
 * Owns the WebGL renderer, the scene, its lights, the main camera and the
 * post-processing chain. Handles resizing (including portrait/landscape FOV) and
 * adaptive quality in one place.
 *
 * Lighting: a warm sun (DirectionalLight with soft shadow mapping), a sky/ground
 * hemisphere fill and, on the PBR tiers, a procedural sky environment map for
 * reflections on glass, paint and metal.
 */
export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly tier: QualityTier;
  readonly post: PostFX | null = null;
  portrait = false;
  /** Current and maximum render resolution scale (adaptive). */
  ratio = 1;
  /** Real-time shadows are on (otherwise characters use blob shadows). */
  shadows = false;
  private readonly maxRatio: number;
  private slowTime = 0;
  private fastTime = 0;
  /** Steps of run-time downgrade taken (resolution first, then bloom, then shadows). */
  private degraded = 0;
  private resizeListeners: Array<() => void> = [];
  private shadowListeners: Array<(on: boolean) => void> = [];

  constructor(canvas: HTMLCanvasElement) {
    installAtmosphere();
    const spec = activeSpec();
    this.tier = activeTier();
    const dpr = window.devicePixelRatio || 1;
    // With post-processing the scene is antialiased by the composer's MSAA buffer instead.
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !spec.post && dpr < 2,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.maxRatio = Math.min(dpr, CONFIG.render.maxPixelRatio, spec.maxPixelRatio);
    this.ratio = this.maxRatio;
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.info.autoReset = false;
    if (spec.post) {
      // Tone mapping happens in the grade pass.
      this.renderer.toneMapping = THREE.NoToneMapping;
    } else {
      this.renderer.toneMapping = THREE.NeutralToneMapping;
      this.renderer.toneMappingExposure = 1.05;
      // Cheap colour grade for the low tier, done by the browser compositor.
      canvas.style.filter = 'saturate(1.12) contrast(1.04)';
    }

    this.scene.background = new THREE.Color(CONFIG.colors.skyBottom);
    this.scene.fog = new THREE.Fog(CONFIG.colors.skyBottom, CONFIG.render.fogNear, CONFIG.render.fogFar);

    this.camera = new THREE.PerspectiveCamera(CONFIG.render.fov, 1, CONFIG.render.near, CONFIG.render.far);

    // Bright, warm storybook lighting: a strong sky fill keeps shadows cheerful, not murky.
    this.hemi = new THREE.HemisphereLight(spec.pbr ? 0xfff3e2 : 0xdff1ff, 0xffd9b0, spec.pbr ? 0.8 : 1.45);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d6, spec.pbr ? 3.0 : 1.5);
    // The player stays near the origin while the world scrolls, so the sun (and its
    // shadow camera) can stay put: shadows never swim or shimmer.
    this.sun.target.position.set(0, 0, -14);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(70).add(this.sun.target.position);
    this.scene.add(this.sun, this.sun.target);

    if (spec.pbr) {
      this.scene.environment = buildEnvironment(this.renderer);
      this.scene.environmentIntensity = 0.45;
    }

    if (spec.shadows) {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      const s = this.sun.shadow;
      s.mapSize.set(spec.shadowMapSize, spec.shadowMapSize);
      const cam = s.camera;
      cam.left = -24;
      cam.right = 24;
      cam.top = 30;
      cam.bottom = -34;
      cam.near = 20;
      cam.far = 130;
      cam.updateProjectionMatrix();
      s.bias = -0.0004;
      s.normalBias = 0.03;
      s.radius = 3;
      this.sun.castShadow = true;
      this.shadows = true;
    }

    if (spec.post) this.post = new PostFX(this.renderer, this.scene, this.camera, spec);

    window.addEventListener('resize', this.resize);
    window.addEventListener('orientationchange', this.resize);
    this.resize();
  }

  onResize(fn: () => void): void {
    this.resizeListeners.push(fn);
  }

  /** Told when real-time shadows are switched off at run time (to bring back blob shadows). */
  onShadowsChanged(fn: (on: boolean) => void): void {
    this.shadowListeners.push(fn);
  }

  render(dt = 1 / 60): void {
    // Count draw calls for the whole frame (scene, shadows and post passes together).
    this.renderer.info.reset();
    if (this.post) this.post.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /**
   * Adaptive quality: if frames are consistently slow, render fewer pixels; once at the
   * lowest resolution, drop bloom, then real-time shadows. With plenty of headroom the
   * resolution steps back up. `frameSeconds` is the real frame time.
   */
  adapt(frameSeconds: number): void {
    if (frameSeconds <= 0 || frameSeconds > 0.25) return; // ignore tab switches and hitches
    const min = 0.75;
    if (frameSeconds > 1 / 45) {
      this.slowTime += frameSeconds;
      this.fastTime = 0;
      if (this.slowTime > 2) {
        this.slowTime = 0;
        if (this.ratio > min) this.setRatio(Math.max(min, this.ratio - 0.25));
        else this.degrade();
      }
    } else if (frameSeconds < 1 / 58) {
      this.fastTime += frameSeconds;
      this.slowTime = Math.max(0, this.slowTime - frameSeconds);
      if (this.fastTime > 6 && this.ratio < this.maxRatio) {
        this.setRatio(Math.min(this.maxRatio, this.ratio + 0.25));
        this.fastTime = 0;
      }
    }
  }

  /** One step cheaper at run time (materials stay as they are). */
  private degrade(): void {
    if (this.post && this.post.bloom.enabled) {
      this.post.bloom.enabled = false;
    } else if (this.shadows) {
      this.shadows = false;
      this.sun.castShadow = false;
      this.renderer.shadowMap.enabled = false;
      for (const fn of this.shadowListeners) fn(false);
    } else return;
    this.degraded++;
  }

  private setRatio(r: number): void {
    this.ratio = r;
    this.renderer.setPixelRatio(r);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.post?.setSize(window.innerWidth, window.innerHeight, r);
    setOutlinePixelSize(this.camera.fov, window.innerHeight * r);
  }

  private resize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h, this.renderer.getPixelRatio());
    this.portrait = h > w;
    this.camera.aspect = w / h;
    this.camera.fov = this.portrait ? CONFIG.render.fovPortrait : CONFIG.render.fov;
    this.camera.updateProjectionMatrix();
    setOutlinePixelSize(this.camera.fov, h * this.renderer.getPixelRatio());
    for (const fn of this.resizeListeners) fn();
  };
}

/**
 * Mark which meshes cast and receive real-time shadows. Ink outlines never do. Cheap
 * to call; does nothing visible when shadows are off.
 */
export function setShadows(root: THREE.Object3D, cast: boolean, receive: boolean): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.name === 'outline' || m.userData.outline) return;
    m.castShadow = cast;
    m.receiveShadow = receive;
  });
}

/**
 * After the scene is built: every opaque lit mesh casts and receives shadows (sky, ink
 * outlines, particles, rain and blob shadows are unlit and are skipped). Flags set to
 * false beforehand with `userData.noCast` / `userData.noReceive` are respected.
 */
export function applyShadowFlags(scene: THREE.Object3D): void {
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.name === 'outline' || Array.isArray(m.material)) return;
    const mat = m.material as THREE.Material & { isMeshStandardMaterial?: boolean; isMeshLambertMaterial?: boolean };
    if (!(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial) || mat.transparent) return;
    m.castShadow = !m.userData.noCast;
    m.receiveShadow = !m.userData.noReceive;
  });
}
