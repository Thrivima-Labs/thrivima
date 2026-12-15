/**
 * What the active sketch draws around its geometry (plan §3.11, SK-6,
 * SK-13): the sketch-plane grid with the plane's own axes, the plane fill,
 * and a veil that turns the model to 35 % while the sketch is edited.
 *
 * The grid is the world grid's (plan §3.8) drawn in the sketch frame: one
 * quad, anti-aliased lines from screen-space derivatives, spacing stepping by
 * decades so cells stay between 8 and 80 px with each decade fading in and
 * out, a fade with distance and at grazing angles so it never ends in a hard
 * edge. The plane fill rides on the same quad and fades the same way, so it
 * reads as a soft-edged plane when the view turns. The in-plane axes take the
 * colour of the world axis they lie along (X red, Y green, Z blue), else
 * --sk-reference, so a Front sketch shows red across and blue up (SK-13).
 *
 * The veil is a full-screen quad in the view's own background colours at
 * 65 %, drawn after the model and before the sketch: the model reads at 35 %
 * and the sketch keeps its contrast on any face, with no transparency sorting
 * and no change to the model's materials.
 */
import * as THREE from "three";
import type { ViewportPalette } from "../theme";
import type { Frame } from "./types";

/** The finest grid spacing, mm; the drawn spacing is this times a power of 10 (as the world grid). */
export const SKETCH_GRID_MINOR_MM = 1;
/**
 * Share of the model's colour left visible under the veil. Plan §3.11 asks
 * for bodies at 35 % and for sketch curves at 3:1 or more against the dimmed
 * face (SK-6). In Paper, 35 % gives --sk-under 4.0:1 on a lit CAD-satin top
 * face. In Graphite the veil darkens towards the background, and at 35 % the
 * same face left --sk-under (#6ea8ff) at 2.4:1; at 25 % it was 3.3:1. The
 * Component environment with fill and rim lights (main, 6e076dd) lights that
 * face more, so 25 % fell to 2.98:1; at 22 % it is 3.26:1, with the halo
 * making 3.5:1 or more on every face in both themes (e2e/sketchgl.mjs).
 */
export const MODEL_VISIBILITY: Readonly<Record<"dark" | "light", number>> = { dark: 0.22, light: 0.35 };

const MINOR_ALPHA = 0.55;
const MAJOR_ALPHA = 0.9;

/**
 * The spacing of the finest grid lines that are at least half drawn, mm,
 * given the world size of a CSS pixel on the plane: what "Grid 10 mm"
 * should say. The same decade rule as the shader below and the world grid.
 */
export function sketchGridSpacing(worldPerPixel: number, fixed?: number | null): number {
  const base = fixed && fixed > 0 ? fixed : SKETCH_GRID_MINOR_MM;
  const L = Math.log10(Math.max((8 * worldPerPixel) / base, 1e-6));
  // A fixed spacing is never drawn finer than itself.
  if (fixed && fixed > 0 && L <= 0) return fixed;
  const k = Math.ceil(L);
  const s0 = base * 10 ** k;
  // Rounded so 10 ** k reads as the decimal it stands for (0.1, not 0.10000000000000002).
  return Number((k - L >= 0.5 ? s0 : s0 * 10).toPrecision(6));
}

/** The world axis token a plane axis lies along, else --sk-reference. */
export function axisToken(axis: readonly number[]): string {
  const tokens = ["--axis-x", "--axis-y", "--axis-z"];
  for (let i = 0; i < 3; i++) if (Math.abs(axis[i]) > 0.999) return tokens[i];
  return "--sk-reference";
}

const gridVertex = /* glsl */ `
uniform vec2 uCentre;
uniform float uHalf;
varying vec2 vLocal;
void main() {
  // The quad follows the camera in plane coordinates: no matrix updates per frame.
  vLocal = uCentre + position.xy * 2.0 * uHalf;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vLocal, 0.0, 1.0);
}`;

const gridFragment = /* glsl */ `
uniform float uMinor, uFade, uGrid, uFillAlpha, uAxisX, uAxisY, uFixed;
uniform vec3 uCam, uMinorColor, uMajorColor, uXColor, uYColor, uFillColor;
varying vec2 vLocal;

float gridLine(vec2 p, float spacing) {
  vec2 c = p / spacing;
  vec2 d = max(fwidth(c), vec2(1e-6));
  vec2 g = abs(fract(c - 0.5) - 0.5) / d;
  return 1.0 - clamp(min(g.x, g.y), 0.0, 1.0);
}

void main() {
  vec2 p = vLocal;
  vec2 wpp = fwidth(p);
  float L = log(max(8.0 * max(wpp.x, wpp.y) / uMinor, 1e-6)) / log(10.0);
  float k = ceil(L);
  float f = k - L;
  // A fixed spacing (uMinor is it): never finer, fully drawn when zoomed in.
  if (uFixed > 0.5 && L <= 0.0) { k = 0.0; f = 1.0; }
  float s0 = uMinor * pow(10.0, k);
  float a0 = gridLine(p, s0) * ${MINOR_ALPHA.toFixed(2)} * f;
  float a1 = gridLine(p, s0 * 10.0) * mix(${MINOR_ALPHA.toFixed(2)}, ${MAJOR_ALPHA.toFixed(2)}, f);
  float a2 = gridLine(p, s0 * 100.0) * ${MAJOR_ALPHA.toFixed(2)};
  float a = max(a0, max(a1, a2));
  vec3 col = mix(uMinorColor, uMajorColor, clamp((a - ${MINOR_ALPHA.toFixed(2)}) / ${(MAJOR_ALPHA - MINOR_ALPHA).toFixed(2)}, 0.0, 1.0));
  vec2 axis = abs(p) / max(wpp, vec2(1e-6));
  float xAxis = (1.0 - clamp(axis.y - 0.5, 0.0, 1.0)) * uAxisX;
  float yAxis = (1.0 - clamp(axis.x - 0.5, 0.0, 1.0)) * uAxisY;
  if (xAxis > 0.0) { col = mix(col, uXColor, xAxis); a = max(a, xAxis * ${MAJOR_ALPHA.toFixed(2)}); }
  if (yAxis > 0.0) { col = mix(col, uYColor, yAxis); a = max(a, yAxis * ${MAJOR_ALPHA.toFixed(2)}); }
  vec3 V = normalize(uCam - vec3(p, 0.0));
  float grazing = smoothstep(0.02, 0.25, abs(V.z));
  float fade = 1.0 - smoothstep(uFade * 0.35, uFade, length(p - uCam.xy));
  float ga = a * uGrid * grazing * fade;
  float fa = uFillAlpha * fade * grazing;
  // The grid over the fill.
  float alpha = ga + fa * (1.0 - ga);
  if (alpha < 0.002) discard;
  gl_FragColor = vec4((col * ga + uFillColor * fa * (1.0 - ga)) / alpha, alpha);
  #include <colorspace_fragment>
}`;

const veilVertex = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// The background three draws for an sRGB texture is the texture itself, not
// tone mapped: sampling the same texture at the same place gives the same
// colour. Without one (another background), the two tokens' gradient.
const veilFragment = /* glsl */ `
uniform sampler2D uBackground;
uniform float uHasTexture;
uniform vec3 uTop, uBottom;
uniform vec4 uViewport;
uniform float uStrength;
void main() {
  vec2 uv = (gl_FragCoord.xy - uViewport.xy) / max(uViewport.zw, vec2(1.0));
  vec3 c = uHasTexture > 0.5 ? texture2D(uBackground, uv).rgb : mix(uBottom, uTop, uv.y);
  gl_FragColor = vec4(c, uStrength);
  #include <colorspace_fragment>
}`;

const noRaycast = () => undefined;

/** Bounds that are not content: the clip planes and frustum culling skip them. */
function boundless(g: THREE.BufferGeometry) {
  g.boundingBox = new THREE.Box3();
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), -1);
}

export class SketchPlane {
  readonly grid: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly veil: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private fillAlpha = 0;
  private readonly inverse = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly viewport = new THREE.Vector4();

  /**
   * `owner` is the object in whose frame the plane lies (the sketch layer's
   * group); `orbitRadius` reports the camera's orbit distance each frame.
   */
  constructor(
    private owner: THREE.Object3D,
    private orbitRadius: () => number,
    /** Called once per drawn frame with the grid, before the draw. */
    private onDraw: () => void,
  ) {
    const gridGeometry = new THREE.PlaneGeometry(1, 1);
    boundless(gridGeometry);
    this.grid = new THREE.Mesh(
      gridGeometry,
      new THREE.ShaderMaterial({
        vertexShader: gridVertex,
        fragmentShader: gridFragment,
        uniforms: {
          uMinor: { value: SKETCH_GRID_MINOR_MM },
          uFixed: { value: 0 },
          uFade: { value: 1000 },
          uGrid: { value: 1 },
          uFillAlpha: { value: 0 },
          uAxisX: { value: 1 },
          uAxisY: { value: 1 },
          uCam: { value: new THREE.Vector3() },
          uCentre: { value: new THREE.Vector2() },
          uHalf: { value: 1000 },
          uMinorColor: { value: new THREE.Color() },
          uMajorColor: { value: new THREE.Color() },
          uXColor: { value: new THREE.Color() },
          uYColor: { value: new THREE.Color() },
          uFillColor: { value: new THREE.Color() },
        },
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        // Exact token colours, like the world grid: through the tone mapper's toe the Graphite lines would sink.
        toneMapped: false,
      }),
    );
    this.grid.frustumCulled = false;
    this.grid.raycast = noRaycast;
    this.grid.userData.noAO = true;
    // It follows the camera: never content for the clip planes.
    this.grid.userData.noBounds = true;
    this.grid.onBeforeRender = (_r, _s, camera) => this.follow(camera);

    const veilGeometry = new THREE.PlaneGeometry(2, 2);
    boundless(veilGeometry);
    this.veil = new THREE.Mesh(
      veilGeometry,
      new THREE.ShaderMaterial({
        vertexShader: veilVertex,
        fragmentShader: veilFragment,
        uniforms: {
          uBackground: { value: null },
          uHasTexture: { value: 0 },
          uTop: { value: new THREE.Color() },
          uBottom: { value: new THREE.Color() },
          uViewport: { value: new THREE.Vector4(0, 0, 1, 1) },
          uStrength: { value: 1 - MODEL_VISIBILITY.dark },
        },
        transparent: true,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      }),
    );
    this.veil.frustumCulled = false;
    this.veil.raycast = noRaycast;
    this.veil.userData.noAO = true;
    this.veil.userData.noBounds = true;
    this.veil.onBeforeRender = (renderer, scene) => {
      const u = this.veil.material.uniforms;
      renderer.getCurrentViewport(this.viewport);
      u.uViewport.value.copy(this.viewport);
      const bg = scene.background as (THREE.Texture & { isCubeTexture?: boolean }) | THREE.Color | null;
      const texture = bg && (bg as THREE.Texture).isTexture && !(bg as { isCubeTexture?: boolean }).isCubeTexture ? (bg as THREE.Texture) : null;
      u.uBackground.value = texture;
      u.uHasTexture.value = texture ? 1 : 0;
      if (!texture && bg && (bg as THREE.Color).isColor) {
        u.uTop.value.copy(bg as THREE.Color);
        u.uBottom.value.copy(bg as THREE.Color);
      }
    };
  }

  get objects(): readonly THREE.Object3D[] {
    return [this.veil, this.grid];
  }

  setOrder(veil: number, grid: number) {
    this.veil.renderOrder = veil;
    this.grid.renderOrder = grid;
  }

  /** Colours for `p`; `frame` decides the axis colours. */
  setPalette(p: ViewportPalette, frame: Frame) {
    const u = this.grid.material.uniforms;
    u.uMinorColor.value.copy(p.tone("--grid-minor").color);
    u.uMajorColor.value.copy(p.tone("--grid-major").color);
    u.uXColor.value.copy(p.tone(axisToken(frame.x)).color);
    u.uYColor.value.copy(p.tone(axisToken(frame.y)).color);
    const fill = p.tone("--sk-plane-fill");
    u.uFillColor.value.copy(fill.color);
    this.fillAlpha = fill.alpha;
    const v = this.veil.material.uniforms;
    v.uTop.value.copy(p.tone("--viewport-top").color);
    v.uBottom.value.copy(p.tone("--viewport-bottom").color);
    v.uStrength.value = 1 - MODEL_VISIBILITY[p.theme];
  }

  /** What to draw: the fill, the grid (with or without each of its axes), and the veil over the model. */
  show(fill: boolean, grid: boolean, veil: boolean, axes: { x: boolean; y: boolean } = { x: true, y: true }) {
    const u = this.grid.material.uniforms;
    u.uGrid.value = grid ? 1 : 0;
    u.uAxisX.value = axes.x ? 1 : 0;
    u.uAxisY.value = axes.y ? 1 : 0;
    u.uFillAlpha.value = fill ? this.fillAlpha : 0;
    this.grid.visible = fill || grid;
    this.veil.visible = veil;
  }

  /** Which of the plane's own axes the grid draws. */
  get axesShown(): { x: boolean; y: boolean } {
    const u = this.grid.material.uniforms;
    return { x: u.uAxisX.value > 0, y: u.uAxisY.value > 0 };
  }

  /** Draw the grid at `mm` (and its decades when zoomed out); null or 0 follows the zoom. */
  setSpacing(mm: number | null | undefined) {
    const u = this.grid.material.uniforms;
    const fixed = mm && mm > 0 ? mm : 0;
    u.uMinor.value = fixed || SKETCH_GRID_MINOR_MM;
    u.uFixed.value = fixed ? 1 : 0;
    this.fixed = fixed || null;
  }

  /** The fixed spacing, mm, or null when it follows the zoom. */
  fixed: number | null = null;

  get gridShown(): boolean {
    return this.grid.visible && this.grid.material.uniforms.uGrid.value > 0;
  }

  /** Puts the quad under the camera, in plane coordinates, and sets the fades (plan §3.8). */
  private follow(camera: THREE.Camera) {
    const u = this.grid.material.uniforms;
    this.inverse.copy(this.owner.matrixWorld).invert();
    const cam = this.v.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.inverse);
    u.uCam.value.copy(cam);
    // Centred under the camera, and far enough out that the distance fade, not the quad's edge, ends the grid.
    const dist = Math.max(this.orbitRadius(), Math.abs(cam.z), 1e-3);
    u.uCentre.value.set(cam.x, cam.y);
    u.uHalf.value = 3 * dist;
    u.uFade.value = 2.5 * dist;
    this.onDraw();
  }

  dispose() {
    this.grid.geometry.dispose();
    this.grid.material.dispose();
    this.veil.geometry.dispose();
    this.veil.material.dispose();
  }
}
