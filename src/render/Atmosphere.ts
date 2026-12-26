import * as THREE from 'three';

/**
 * Atmosphere: replaces three.js's fog shader chunks (for every material, the ink outlines
 * included) with a softer "aerial perspective" fog:
 *
 * - the usual distance fog,
 * - plus a thin haze that builds up with distance and hangs lowest near the ground, so
 *   streets and landmarks fall back in layers (a cheap stand-in for volumetric fog),
 * - plus a warm glow in the haze toward the sun, as if light scatters through it.
 *
 * Call installAtmosphere() once before any material compiles.
 */
export const SUN_DIRECTION = new THREE.Vector3(0.55, 0.85, 0.42).normalize();
/** Where the sun's glow sits in the sky ahead of the player (stylised: the light itself
 * comes from behind so the characters are lit from the front). */
export const GLOW_DIRECTION = new THREE.Vector3(0.35, 0.18, -1).normalize();

let installed = false;

export function installAtmosphere(): void {
  if (installed) return;
  installed = true;
  const g = GLOW_DIRECTION;
  const glow = `vec3(${g.x.toFixed(4)}, ${g.y.toFixed(4)}, ${g.z.toFixed(4)})`;

  THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorld;
#endif`;

  THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // World position from view space (inverse of the view matrix's rotation + translation).
  vFogWorld = transpose(mat3(viewMatrix)) * (mvPosition.xyz - viewMatrix[3].xyz);
#endif`;

  THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorld;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;

  THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  // Aerial haze: thicker with distance, thickest near the ground.
  float hazeH = exp( - max( vFogWorld.y, 0.0 ) * 0.03 );
  float haze = ( 1.0 - exp( - vFogDepth * 0.008 ) ) * ( 0.1 + 0.18 * hazeH );
  fogFactor = clamp( max( fogFactor, haze ), 0.0, 1.0 );
  // Light scattering in the haze toward the sun's glow.
  vec3 fogDir = normalize( vFogWorld - cameraPosition );
  float scatter = pow( max( dot( fogDir, ${glow} ), 0.0 ), 6.0 );
  vec3 hazeColor = fogColor + vec3( 1.0, 0.82, 0.55 ) * scatter * 0.35;
  gl_FragColor.rgb = mix( gl_FragColor.rgb, hazeColor, fogFactor );
#endif`;
}
