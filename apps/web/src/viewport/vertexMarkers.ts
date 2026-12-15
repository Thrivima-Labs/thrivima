/**
 * Round markers for highlighted vertices (plan §3.6, C1 "vertex:" refs). A
 * vertex has no size of its own, so a highlighted one is a disc of fixed
 * screen size in the style's colour, ringed by --select-halo so it reads on
 * any material. Like a highlighted edge, a selected vertex also shows where
 * the part hides it: a second, faint pass drawn only behind faces.
 *
 * One `THREE.Points` per style and pass, with a buffer rewritten in place:
 * hover changes the marker up to once a frame without allocating.
 */
import * as THREE from "three";
import { HIDDEN_HIGHLIGHT_OPACITY } from "./highlight";

/** Marker diameter, CSS px: selected-like styles, and hover (lighter and smaller, as hover edges are). */
export const VERTEX_MARKER_PX = { select: 10, preselect: 9 } as const;
/** The halo around a marker, CSS px. */
const HALO_PX = 1.5;

const vertexShader = /* glsl */ `
uniform float size;
uniform float pixelRatio;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // Points ignore polygon offset: pull the marker toward the camera so the faces meeting at the vertex never cover it.
  gl_Position.z -= 4e-4 * gl_Position.w;
  gl_PointSize = (size + ${(2 * HALO_PX).toFixed(1)} + 2.0) * pixelRatio;
}`;

const fragmentShader = /* glsl */ `
uniform vec3 color;
uniform vec3 haloColor;
uniform float haloAlpha;
uniform float opacity;
uniform float size;
uniform float pixelRatio;
float cover(float r, float d) { return clamp((r - d) * pixelRatio + 0.5, 0.0, 1.0); }
void main() {
  float box = size + ${(2 * HALO_PX).toFixed(1)} + 2.0;
  float d = length(gl_PointCoord - vec2(0.5)) * box;
  float r = 0.5 * size;
  float disc = cover(r, d);
  float halo = (cover(r + ${HALO_PX.toFixed(1)}, d) - disc) * haloAlpha;
  float a = disc + halo;
  if (a < 0.004) discard;
  gl_FragColor = vec4((color * disc + haloColor * halo) / a, a * opacity);
  #include <colorspace_fragment>
}`;

/** A marker material: `hidden` draws only where something is in front of the vertex. */
export function vertexMarkerMaterial(o: { color: THREE.Color; halo: THREE.Color; haloAlpha: number; size: number; hidden: boolean }): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      color: { value: o.color.clone() },
      haloColor: { value: o.halo.clone() },
      haloAlpha: { value: o.hidden ? 0 : o.haloAlpha },
      opacity: { value: o.hidden ? HIDDEN_HIGHLIGHT_OPACITY : 1 },
      size: { value: o.size },
      pixelRatio: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    depthFunc: o.hidden ? THREE.GreaterDepth : THREE.LessEqualDepth,
    // Chrome, like the highlight lines: the token's own colour on screen.
    toneMapped: false,
  });
  return m;
}

const noRaycast = () => undefined;

/** The markers of one style and pass on one body, in a buffer rewritten in place. */
export class VertexMarkers {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private attr: THREE.BufferAttribute;

  constructor(material: THREE.ShaderMaterial, order: number) {
    const g = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(new Float32Array(3 * 4), 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("position", this.attr);
    this.points = new THREE.Points(g, material);
    this.points.raycast = noRaycast;
    this.points.renderOrder = order;
    // A few markers on the body: never culled by stale bounds, never part of the content bounds or the AO.
    this.points.frustumCulled = false;
    this.points.userData.noBounds = true;
    this.points.userData.noAO = true;
    // Sizes are CSS px; the shader needs device px.
    this.points.onBeforeRender = (renderer) => {
      this.points.material.uniforms.pixelRatio.value = renderer.getPixelRatio();
    };
  }

  /** Shows a marker at each point (body space), drawn with `material`. */
  show(points: readonly (readonly [number, number, number])[], material: THREE.ShaderMaterial) {
    if (points.length * 3 > this.attr.array.length) {
      this.attr = new THREE.BufferAttribute(new Float32Array(points.length * 6), 3).setUsage(THREE.DynamicDrawUsage);
      // A new geometry: a replaced attribute would keep its old GPU buffer until dispose.
      this.points.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", this.attr);
      this.points.geometry = g;
    }
    const a = this.attr.array as Float32Array;
    points.forEach((p, i) => a.set(p, i * 3));
    this.attr.clearUpdateRanges();
    this.attr.addUpdateRange(0, points.length * 3);
    this.attr.needsUpdate = true;
    this.points.geometry.setDrawRange(0, points.length);
    this.points.material = material;
    this.points.visible = points.length > 0;
  }

  hide() {
    this.points.visible = false;
  }

  dispose() {
    this.points.geometry.dispose();
  }
}
