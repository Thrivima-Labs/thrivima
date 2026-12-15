/**
 * The world grid (plan §3.8, REN-6, RS-4): infinite and adaptive, drawn by a
 * fragment shader on one quad that follows the camera. Lines are anti-aliased
 * with screen-space derivatives; spacing steps by decades so cells stay
 * between 8 and 80 px, and each decade fades in and out instead of popping.
 * The grid fades with distance and at grazing angles, so it never ends in a
 * hard edge, and dims when the camera is below the ground. The X and Y axes
 * are drawn in their axis colours. It is backdrop: bodies always cover it.
 */
import * as THREE from "three";
import type { ViewportPalette } from "./theme";

/** The finest spacing the grid steps from, mm; the drawn spacing is this times a power of 10. */
export const GRID_MINOR_MM = 1;

/** Line alphas of the validated grid (plan §3.8): minor .55, major and axes .9. */
const MINOR_ALPHA = 0.55;
const MAJOR_ALPHA = 0.9;
/** Grid alpha with the camera below the ground (plan §3.8). */
const BELOW_ALPHA = 0.35;

const vertexShader = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// Three decades at once: s0 fades in as it opens up (8 to 80 px cells), s1
// goes from minor to major strength, s2 is major. When the decade rolls
// over, s1 becomes s0 and s2 becomes s1 with the same alpha, so no line
// changes strength at the step.
const fragmentShader = /* glsl */ `
uniform float uMinor, uFade, uAlpha, uAxes;
uniform vec3 uCam, uMinorColor, uMajorColor, uXColor, uYColor;
varying vec3 vWorld;

float gridLine(vec2 p, float spacing) {
  vec2 c = p / spacing;
  vec2 d = max(fwidth(c), vec2(1e-6));
  vec2 g = abs(fract(c - 0.5) - 0.5) / d;
  return 1.0 - clamp(min(g.x, g.y), 0.0, 1.0);
}

void main() {
  vec2 p = vWorld.xy;
  vec2 wpp = fwidth(p);
  float L = log(max(8.0 * max(wpp.x, wpp.y) / uMinor, 1e-6)) / log(10.0);
  float k = ceil(L);
  float f = k - L;
  float s0 = uMinor * pow(10.0, k);
  float a0 = gridLine(p, s0) * ${MINOR_ALPHA.toFixed(2)} * f;
  float a1 = gridLine(p, s0 * 10.0) * mix(${MINOR_ALPHA.toFixed(2)}, ${MAJOR_ALPHA.toFixed(2)}, f);
  float a2 = gridLine(p, s0 * 100.0) * ${MAJOR_ALPHA.toFixed(2)};
  float a = max(a0, max(a1, a2));
  vec3 col = mix(uMinorColor, uMajorColor, clamp((a - ${MINOR_ALPHA.toFixed(2)}) / ${(MAJOR_ALPHA - MINOR_ALPHA).toFixed(2)}, 0.0, 1.0));
  vec2 axis = abs(p) / max(wpp, vec2(1e-6));
  float xAxis = (1.0 - clamp(axis.y - 0.5, 0.0, 1.0)) * uAxes;
  float yAxis = (1.0 - clamp(axis.x - 0.5, 0.0, 1.0)) * uAxes;
  if (xAxis > 0.0) { col = mix(col, uXColor, xAxis); a = max(a, xAxis * ${MAJOR_ALPHA.toFixed(2)}); }
  if (yAxis > 0.0) { col = mix(col, uYColor, yAxis); a = max(a, yAxis * ${MAJOR_ALPHA.toFixed(2)}); }
  vec3 V = normalize(uCam - vWorld);
  float grazing = smoothstep(0.02, 0.25, abs(V.z));
  float fade = 1.0 - smoothstep(uFade * 0.35, uFade, length(p - uCam.xy));
  a *= grazing * fade * uAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export type Grid = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

export function createGrid(p: ViewportPalette): Grid {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMinor: { value: GRID_MINOR_MM },
      uFade: { value: 1000 },
      uAlpha: { value: 1 },
      uAxes: { value: 1 },
      uCam: { value: new THREE.Vector3() },
      uMinorColor: { value: new THREE.Color() },
      uMajorColor: { value: new THREE.Color() },
      uXColor: { value: new THREE.Color() },
      uYColor: { value: new THREE.Color() },
    },
    vertexShader,
    fragmentShader,
    // Blended, but drawn with the opaque objects, before them (renderOrder
    // -2), and writing no depth: the grid is part of the backdrop, and every
    // body covers it. It never shows through a face lying on the ground (a
    // Round 1 finding), and seen from below it does not stripe the part.
    // (three skips blending for NormalBlending without `transparent`; a
    // custom blend with the same colour factors is kept. The drawing
    // buffer's alpha stays 1: the canvas is composited over the page, and a
    // blended alpha let the page show through the lines, white on Paper.)
    transparent: false,
    blending: THREE.CustomBlending,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
    side: THREE.DoubleSide,
    // Exact token colours: through the tone mapper's toe the Graphite lines
    // would sink into the background.
    toneMapped: false,
  });
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  grid.name = "grid";
  grid.renderOrder = -2;
  grid.userData.noAO = true;
  grid.userData.vpGrid = true;
  // It follows the camera; the navigation keeps the ground in the clip planes itself.
  grid.userData.noBounds = true;
  // It is re-placed under the camera every frame; its bounds are not content.
  grid.frustumCulled = false;
  paintGrid(grid, p);
  return grid;
}

/** Recolours the grid for a theme without rebuilding it. */
export function paintGrid(grid: Grid, p: ViewportPalette) {
  const u = grid.material.uniforms;
  u.uMinorColor.value.copy(p.tone("--grid-minor").color);
  u.uMajorColor.value.copy(p.tone("--grid-major").color);
  u.uXColor.value.copy(p.tone("--axis-x").color);
  u.uYColor.value.copy(p.tone("--axis-y").color);
}

/**
 * Whether the grid draws the world X and Y axes. While a sketch is edited
 * they step aside: the sketch draws its own axes, and a Top, Front or Right
 * sketch's X axis lies on the world's, where a hovered or picked sketch axis
 * would read as drawn over a red line.
 */
export function setGridAxes(grid: Grid, on: boolean) {
  grid.material.uniforms.uAxes.value = on ? 1 : 0;
}

/**
 * Follows the camera: a quad 6 orbit distances across under the target,
 * faded from 0.35 to 1 times 2.5 distances around the camera (plan §3.8).
 */
export function placeGrid(grid: Grid, camera: THREE.Camera, target: THREE.Vector3, dist: number) {
  grid.position.set(target.x, target.y, 0);
  grid.scale.set(6 * dist, 6 * dist, 1);
  const u = grid.material.uniforms;
  u.uCam.value.copy(camera.position);
  u.uFade.value = 2.5 * dist;
  u.uAlpha.value = camera.position.z < 0 ? BELOW_ALPHA : 1;
}

/**
 * The spacing of the finest grid lines that are at least half drawn at the
 * orbit target, mm, given the world size of a CSS pixel there: what a
 * "Grid 10 mm" readout should say (same decade rule as the shader).
 */
export function gridSpacingAt(worldPerPixel: number): number {
  const L = Math.log10(Math.max((8 * worldPerPixel) / GRID_MINOR_MM, 1e-6));
  const k = Math.ceil(L);
  const s0 = GRID_MINOR_MM * 10 ** k;
  return k - L >= 0.5 ? s0 : s0 * 10;
}
